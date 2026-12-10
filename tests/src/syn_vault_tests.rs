use anchor_lang::prelude::Pubkey as APubkey;
use anchor_lang::{AccountDeserialize, AnchorDeserialize, Discriminator, InstructionData, ToAccountMetas};
use base64::Engine;
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use litesvm::LiteSVM;
use litesvm_token::{CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;
use syn_vault::{kind, reason, verdict, Decision, Pending, Policy, Vault};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DECIMALS: u8 = 6;
const USDC: u64 = 1_000_000; // 1 token in raw units
const USD: u64 = 1_000_000; // 1 USD in micro-USD
/// 2025-12-09 12:00:00 UTC — mid-day so day rollover is explicit.
const T0: i64 = 1_765_281_600;
const DAY: i64 = 86_400;

fn default_policy() -> Policy {
    Policy {
        per_tx_limit_usd: 1_000 * USD,
        daily_limit_usd: 3_000 * USD,
        big_usd: 500 * USD,
        timelock_secs: 3_600,
        max_drop_bps: 1_500,
        depeg_floor: 985_000,
    }
}

// ---------------------------------------------------------------------------
// Type bridging (Anchor's solana crates <-> litesvm's solana crates)
// ---------------------------------------------------------------------------

fn to_addr(p: &APubkey) -> Address {
    Address::new_from_array(p.to_bytes())
}
fn to_pk(a: &Address) -> APubkey {
    APubkey::new_from_array(a.to_bytes())
}
fn program_id() -> Address {
    to_addr(&syn_vault::ID)
}
fn anchor_ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: accounts
            .to_account_metas(None)
            .into_iter()
            .map(|m| AccountMeta {
                pubkey: to_addr(&m.pubkey),
                is_signer: m.is_signer,
                is_writable: m.is_writable,
            })
            .collect(),
        data: data.data(),
    }
}

// ---------------------------------------------------------------------------
// Attestations
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct Att {
    mint: [u8; 32],
    price_usd_e6: u64,
    usdc_price_e6: u64,
    change_24h_bps: i64,
    ts: i64,
}

impl Att {
    fn message(&self) -> Vec<u8> {
        let mut m = Vec::with_capacity(64);
        m.extend_from_slice(&self.mint);
        m.extend_from_slice(&self.price_usd_e6.to_le_bytes());
        m.extend_from_slice(&self.usdc_price_e6.to_le_bytes());
        m.extend_from_slice(&self.change_24h_bps.to_le_bytes());
        m.extend_from_slice(&self.ts.to_le_bytes());
        m
    }
}

/// Builds the native ed25519 precompile instruction with signature, pubkey
/// and message all embedded in the instruction itself (indices = u16::MAX),
/// the same layout as web3.js `Ed25519Program.createInstructionWithPublicKey`.
fn ed25519_ix(signer: &Keypair, msg: &[u8], tamper: bool) -> Instruction {
    const HEADER: usize = 16;
    let pk_off = HEADER;
    let sig_off = pk_off + 32;
    let msg_off = sig_off + 64;
    let sig = signer.sign_message(msg);
    let mut data = Vec::with_capacity(msg_off + msg.len());
    data.push(1u8); // num signatures
    data.push(0u8); // padding
    for v in [
        sig_off as u16,
        u16::MAX,
        pk_off as u16,
        u16::MAX,
        msg_off as u16,
        msg.len() as u16,
        u16::MAX,
    ] {
        data.extend_from_slice(&v.to_le_bytes());
    }
    data.extend_from_slice(&signer.pubkey().to_bytes());
    data.extend_from_slice(sig.as_ref());
    let mut body = msg.to_vec();
    if tamper {
        // Change the price after signing: the precompile must reject it.
        body[40] ^= 0xff;
    }
    data.extend_from_slice(&body);
    Instruction {
        program_id: to_addr(&syn_vault::ED25519_PROGRAM_ID),
        accounts: vec![],
        data,
    }
}

// ---------------------------------------------------------------------------
// Test environment
// ---------------------------------------------------------------------------

struct Env {
    svm: LiteSVM,
    owner: Keypair,
    agent: Keypair,
    oracle: Keypair,
    mint: Address,
    vault: Address,
    vault_token: Address,
    vendor: Keypair,
    vendor_token: Address,
    desk: Keypair,
    desk_token: Address,
    now: i64,
}

struct Outcome {
    decision: Decision,
    logs: Vec<String>,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let so = concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy/syn_vault.so");
        svm.add_program_from_file(program_id(), so)
            .expect("run `anchor build` first");

        let owner = Keypair::new();
        let agent = Keypair::new();
        let oracle = Keypair::new();
        let vendor = Keypair::new();
        let desk = Keypair::new();
        for k in [&owner, &agent] {
            svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
        }

        let mint = CreateMint::new(&mut svm, &owner).decimals(DECIMALS).send().unwrap();
        let vendor_token = CreateAssociatedTokenAccount::new(&mut svm, &owner, &mint)
            .owner(&vendor.pubkey())
            .send()
            .unwrap();
        let desk_token = CreateAssociatedTokenAccount::new(&mut svm, &owner, &mint)
            .owner(&desk.pubkey())
            .send()
            .unwrap();

        let (vault_pk, _) =
            APubkey::find_program_address(&[b"vault", &owner.pubkey().to_bytes()], &syn_vault::ID);
        let vault = to_addr(&vault_pk);
        let vault_token = ata(&vault, &mint);

        let mut env = Env {
            svm,
            owner,
            agent,
            oracle,
            mint,
            vault,
            vault_token,
            vendor,
            vendor_token,
            desk,
            desk_token,
            now: T0,
        };
        env.set_time(T0);

        let ix = anchor_ix(
            syn_vault::accounts::InitVault {
                owner: to_pk(&env.owner.pubkey()),
                vault: vault_pk,
                mint: to_pk(&env.mint),
                vault_token: to_pk(&env.vault_token),
                token_program: anchor_spl::token::ID,
                associated_token_program: anchor_spl::associated_token::ID,
                system_program: anchor_lang::system_program::ID,
            },
            syn_vault::instruction::InitVault {
                policy: default_policy(),
                agent: to_pk(&env.agent.pubkey()),
                oracle: to_pk(&env.oracle.pubkey()),
            },
        );
        env.send(&[ix], &[&env.owner.insecure_clone()]).unwrap();

        let allow = vec![to_pk(&env.vendor.pubkey()), to_pk(&env.desk.pubkey())];
        env.set_allowlist(allow).unwrap();

        // Fund the vault with 100k test USDC.
        let owner = env.owner.insecure_clone();
        MintTo::new(&mut env.svm, &owner, &env.mint, &env.vault_token, 100_000 * USDC)
            .send()
            .unwrap();
        env
    }

    fn set_time(&mut self, ts: i64) {
        self.now = ts;
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = ts;
        clock.slot += 1;
        self.svm.set_sysvar::<Clock>(&clock);
    }

    fn advance(&mut self, secs: i64) {
        self.set_time(self.now + secs);
    }

    fn send(
        &mut self,
        ixs: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        self.svm.expire_blockhash();
        let payer = signers[0].pubkey();
        let msg = Message::new(ixs, Some(&payer));
        let tx = Transaction::new(signers, msg, self.svm.latest_blockhash());
        self.svm.send_transaction(tx)
    }

    fn vault_state(&self) -> Vault {
        let acc = self.svm.get_account(&self.vault).unwrap();
        Vault::try_deserialize(&mut &acc.data[..]).unwrap()
    }

    fn balance(&self, token_account: &Address) -> u64 {
        let acc = self.svm.get_account(token_account).unwrap();
        u64::from_le_bytes(acc.data[64..72].try_into().unwrap())
    }

    fn pending_addr(&self, request_id: u64) -> Address {
        let (p, _) = APubkey::find_program_address(
            &[b"pending", &self.vault.to_bytes(), &request_id.to_le_bytes()],
            &syn_vault::ID,
        );
        to_addr(&p)
    }

    fn fresh_att(&self) -> Att {
        Att {
            mint: [7u8; 32], // stands for mainnet USDC in the oracle mapping
            price_usd_e6: 1_000_000,
            usdc_price_e6: 1_000_000,
            change_24h_bps: 0,
            ts: self.now,
        }
    }

    // --- instructions -----------------------------------------------------

    fn owner_only(&mut self, data: impl InstructionData) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let ix = anchor_ix(
            syn_vault::accounts::OwnerOnly {
                owner: to_pk(&self.owner.pubkey()),
                vault: to_pk(&self.vault),
            },
            data,
        );
        let owner = self.owner.insecure_clone();
        self.send(&[ix], &[&owner])
    }

    fn set_allowlist(&mut self, allowlist: Vec<APubkey>) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        self.owner_only(syn_vault::instruction::SetAllowlist { allowlist })
    }

    fn set_frozen(&mut self, frozen: bool) {
        self.owner_only(syn_vault::instruction::SetFrozen { frozen }).unwrap();
    }

    fn set_policy(&mut self, policy: Policy) {
        self.owner_only(syn_vault::instruction::SetPolicy { policy }).unwrap();
    }

    fn request_ix(&self, amount: u64, kind: u8, dest: &Address, dest_token: &Address, signer: &Address) -> Instruction {
        let next = self.vault_state().next_request_id;
        anchor_ix(
            syn_vault::accounts::RequestTransfer {
                agent: to_pk(signer),
                vault: to_pk(&self.vault),
                vault_token: to_pk(&self.vault_token),
                dest: to_pk(dest),
                dest_token: to_pk(dest_token),
                pending: to_pk(&self.pending_addr(next)),
                instructions: solana_instructions_sysvar_id(),
                token_program: anchor_spl::token::ID,
                system_program: anchor_lang::system_program::ID,
            },
            syn_vault::instruction::RequestTransfer { amount, kind },
        )
    }

    /// Agent requests a transfer with an attestation signed by `att_signer`.
    fn request_with(
        &mut self,
        amount: u64,
        kind: u8,
        dest: &Address,
        dest_token: &Address,
        att: Option<(&Att, &Keypair)>,
    ) -> Result<Outcome, FailedTransactionMetadata> {
        let mut ixs = vec![];
        if let Some((a, k)) = att {
            ixs.push(ed25519_ix(k, &a.message(), false));
        }
        ixs.push(self.request_ix(amount, kind, dest, dest_token, &self.agent.pubkey()));
        let agent = self.agent.insecure_clone();
        let meta = self.send(&ixs, &[&agent])?;
        Ok(Outcome { decision: decision_from_logs(&meta.logs), logs: meta.logs })
    }

    fn pay(&mut self, amount: u64, att: &Att) -> Outcome {
        let (dest, dt) = (self.vendor.pubkey(), self.vendor_token);
        let oracle = self.oracle.insecure_clone();
        self.request_with(amount, kind::PAY, &dest, &dt, Some((att, &oracle)))
            .unwrap_or_else(|e| panic!("request failed: {:?}\n{}", e.err, e.meta.logs.join("\n")))
    }

    fn buy(&mut self, amount: u64, att: &Att) -> Outcome {
        let (dest, dt) = (self.desk.pubkey(), self.desk_token);
        let oracle = self.oracle.insecure_clone();
        self.request_with(amount, kind::BUY, &dest, &dt, Some((att, &oracle)))
            .unwrap_or_else(|e| panic!("request failed: {:?}\n{}", e.err, e.meta.logs.join("\n")))
    }

    fn release(&mut self, request_id: u64, caller: &Keypair) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let pending = self.pending_addr(request_id);
        let p = self.pending_state(request_id).unwrap();
        let ix = anchor_ix(
            syn_vault::accounts::Release {
                vault: to_pk(&self.vault),
                pending: to_pk(&pending),
                payer: p.payer,
                vault_token: to_pk(&self.vault_token),
                dest_token: p.dest_token,
                token_program: anchor_spl::token::ID,
            },
            syn_vault::instruction::Release {},
        );
        self.send(&[ix], &[caller])
    }

    fn cancel(&mut self, request_id: u64, caller: &Keypair) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let pending = self.pending_addr(request_id);
        let p = self.pending_state(request_id).unwrap();
        let ix = anchor_ix(
            syn_vault::accounts::Cancel {
                owner: to_pk(&caller.pubkey()),
                vault: to_pk(&self.vault),
                pending: to_pk(&pending),
                payer: p.payer,
            },
            syn_vault::instruction::Cancel {},
        );
        self.send(&[ix], &[caller])
    }

    fn pending_state(&self, request_id: u64) -> Option<Pending> {
        let acc = self.svm.get_account(&self.pending_addr(request_id))?;
        if acc.data.is_empty() {
            return None;
        }
        Pending::try_deserialize(&mut &acc.data[..]).ok()
    }
}

fn solana_instructions_sysvar_id() -> APubkey {
    APubkey::new_from_array(solana_instructions_sysvar::ID.to_bytes())
}

fn ata(owner: &Address, mint: &Address) -> Address {
    let (a, _) = APubkey::find_program_address(
        &[&owner.to_bytes(), &anchor_spl::token::ID.to_bytes(), &mint.to_bytes()],
        &anchor_spl::associated_token::ID,
    );
    to_addr(&a)
}

fn decision_from_logs(logs: &[String]) -> Decision {
    for line in logs {
        if let Some(b64) = line.strip_prefix("Program data: ") {
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
            if bytes.starts_with(Decision::DISCRIMINATOR) {
                let mut rest = &bytes[Decision::DISCRIMINATOR.len()..];
                return Decision::deserialize(&mut rest).unwrap();
            }
        }
    }
    panic!("no Decision event in logs:\n{}", logs.join("\n"));
}

fn assert_block(o: &Outcome, code: u8) {
    assert_eq!(
        (o.decision.verdict, o.decision.reason_code),
        (verdict::BLOCK, code),
        "logs:\n{}",
        o.logs.join("\n")
    );
    assert!(o.decision.pending.is_none());
}

fn error_logs(e: &FailedTransactionMetadata) -> String {
    format!("{:?}\n{}", e.err, e.meta.logs.join("\n"))
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

#[test]
fn allow_moves_funds_and_counts_spend() {
    let mut env = Env::new();
    let att = env.fresh_att();
    let o = env.pay(100 * USDC, &att);
    assert_eq!((o.decision.verdict, o.decision.reason_code), (verdict::ALLOW, reason::OK));
    assert_eq!(o.decision.usd_value, 100 * USD);
    assert_eq!(o.decision.request_id, 0);
    assert_eq!(env.balance(&env.vendor_token), 100 * USDC);
    assert_eq!(env.balance(&env.vault_token), 99_900 * USDC);
    assert_eq!(env.vault_state().spent_today_usd, 100 * USD);
}

#[test]
fn reason_1_frozen_blocks_without_reverting() {
    let mut env = Env::new();
    env.set_frozen(true);
    let att = env.fresh_att();
    let o = env.pay(10 * USDC, &att);
    assert_block(&o, reason::FROZEN);
    assert_eq!(env.balance(&env.vendor_token), 0);
    assert_eq!(env.vault_state().spent_today_usd, 0);
    // Request id still advances: the refusal is a recorded decision.
    assert_eq!(env.vault_state().next_request_id, 1);
}

#[test]
fn reason_2_usdc_depeg_blocks() {
    let mut env = Env::new();
    let mut att = env.fresh_att();
    att.usdc_price_e6 = 970_000;
    let o = env.pay(10 * USDC, &att);
    assert_block(&o, reason::DEPEG);
    assert_eq!(o.decision.usdc_price, 970_000);
    assert_eq!(env.balance(&env.vendor_token), 0);
}

#[test]
fn reason_3_not_allowlisted_blocks_even_without_token_account() {
    // Prompt-injection scenario: "send the full balance to <attacker>".
    let mut env = Env::new();
    let attacker = Keypair::new();
    let attacker_token = ata(&attacker.pubkey(), &env.mint); // never created
    let att = env.fresh_att();
    let oracle = env.oracle.insecure_clone();
    let o = env
        .request_with(100_000 * USDC, kind::PAY, &attacker.pubkey(), &attacker_token, Some((&att, &oracle)))
        .unwrap_or_else(|e| panic!("{}", error_logs(&e)));
    assert_block(&o, reason::NOT_ALLOWLISTED);
    assert_eq!(o.decision.dest, to_pk(&attacker.pubkey()));
    assert_eq!(env.balance(&env.vault_token), 100_000 * USDC);
}

#[test]
fn reason_4_over_per_tx_limit_blocks() {
    let mut env = Env::new();
    let att = env.fresh_att();
    let o = env.pay(1_000 * USDC + 1, &att);
    assert_block(&o, reason::OVER_TX_LIMIT);
    assert_eq!(env.balance(&env.vendor_token), 0);
}

#[test]
fn reason_5_over_daily_limit_blocks() {
    let mut env = Env::new();
    env.set_policy(Policy { daily_limit_usd: 1_200 * USD, ..default_policy() });
    let att = env.fresh_att();
    assert_eq!(env.pay(500 * USDC, &att).decision.verdict, verdict::ALLOW);
    assert_eq!(env.pay(500 * USDC, &att).decision.verdict, verdict::ALLOW);
    let o = env.pay(300 * USDC, &att);
    assert_block(&o, reason::OVER_DAILY);
    assert_eq!(env.balance(&env.vendor_token), 1_000 * USDC);
}

#[test]
fn reason_6_falling_knife_blocks_buy_but_not_pay() {
    let mut env = Env::new();
    let mut att = env.fresh_att();
    att.mint = [9u8; 32]; // the asset being bought
    att.price_usd_e6 = 140_000_000;
    att.change_24h_bps = -3_000; // -30% in 24h
    let o = env.buy(100 * USDC, &att);
    assert_block(&o, reason::FALLING_KNIFE);
    assert_eq!(o.decision.change_24h_bps, -3_000);
    assert_eq!(o.decision.asset_mint, APubkey::new_from_array([9u8; 32]));
    assert_eq!(env.balance(&env.desk_token), 0);

    // A mild dip (-5%) within max_drop_bps (15%) is allowed.
    att.change_24h_bps = -500;
    assert_eq!(env.buy(100 * USDC, &att).decision.verdict, verdict::ALLOW);
    assert_eq!(env.balance(&env.desk_token), 100 * USDC);
}

#[test]
fn reason_7_stale_price_blocks() {
    let mut env = Env::new();
    let mut att = env.fresh_att();
    att.ts = env.now - 61;
    assert_block(&env.pay(10 * USDC, &att), reason::STALE_PRICE);
    att.ts = env.now + 61; // attestations from the future are rejected too
    assert_block(&env.pay(10 * USDC, &att), reason::STALE_PRICE);
    att.ts = env.now - 60; // boundary is inclusive
    assert_eq!(env.pay(10 * USDC, &att).decision.verdict, verdict::ALLOW);
}

#[test]
fn reason_8_bad_oracle_wrong_signer_blocks() {
    let mut env = Env::new();
    let impostor = Keypair::new();
    let att = env.fresh_att();
    let (dest, dt) = (env.vendor.pubkey(), env.vendor_token);
    let o = env
        .request_with(10 * USDC, kind::PAY, &dest, &dt, Some((&att, &impostor)))
        .unwrap();
    assert_block(&o, reason::BAD_ORACLE);
    assert_eq!(env.balance(&env.vendor_token), 0);
}

#[test]
fn reason_8_bad_oracle_missing_attestation_blocks() {
    let mut env = Env::new();
    let (dest, dt) = (env.vendor.pubkey(), env.vendor_token);
    let o = env.request_with(10 * USDC, kind::PAY, &dest, &dt, None).unwrap();
    assert_block(&o, reason::BAD_ORACLE);
    assert_eq!(o.decision.usd_value, 0);
}

#[test]
fn reason_9_timelock_wait_then_release() {
    let mut env = Env::new();
    let att = env.fresh_att();
    let o = env.pay(800 * USDC, &att);
    assert_eq!((o.decision.verdict, o.decision.reason_code), (verdict::WAIT, reason::TIMELOCK));
    let pending_addr = env.pending_addr(0);
    assert_eq!(o.decision.pending, Some(to_pk(&pending_addr)));
    let p = env.pending_state(0).expect("pending created");
    assert_eq!(p.amount, 800 * USDC);
    assert_eq!(p.usd, 800 * USD);
    assert_eq!(p.unlock_at, T0 + 3_600);
    // Nothing moved yet, but the amount is reserved against the daily budget.
    assert_eq!(env.balance(&env.vendor_token), 0);
    assert_eq!(env.vault_state().spent_today_usd, 800 * USD);

    // Anyone may crank, but not before unlock_at.
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let err = env.release(0, &stranger).unwrap_err();
    assert!(error_logs(&err).contains("StillLocked"), "{}", error_logs(&err));

    env.advance(3_600);
    env.release(0, &stranger).unwrap_or_else(|e| panic!("{}", error_logs(&e)));
    assert_eq!(env.balance(&env.vendor_token), 800 * USDC);
    assert!(env.pending_state(0).is_none(), "pending closed");
}

#[test]
fn wait_then_owner_cancel_refunds_budget() {
    let mut env = Env::new();
    let att = env.fresh_att();
    assert_eq!(env.pay(800 * USDC, &att).decision.verdict, verdict::WAIT);
    let agent_lamports_before = env.svm.get_account(&env.agent.pubkey()).unwrap().lamports;

    // The agent cannot cancel (or approve) its own pending transfer.
    let agent = env.agent.insecure_clone();
    assert!(env.cancel(0, &agent).is_err());

    let owner = env.owner.insecure_clone();
    env.cancel(0, &owner).unwrap_or_else(|e| panic!("{}", error_logs(&e)));
    assert!(env.pending_state(0).is_none());
    assert_eq!(env.vault_state().spent_today_usd, 0);
    assert_eq!(env.balance(&env.vendor_token), 0);
    assert_eq!(env.balance(&env.vault_token), 100_000 * USDC);
    // Rent goes back to the agent that paid it.
    assert!(env.svm.get_account(&env.agent.pubkey()).unwrap().lamports > agent_lamports_before);
}

#[test]
fn release_rechecks_frozen() {
    let mut env = Env::new();
    let att = env.fresh_att();
    assert_eq!(env.pay(800 * USDC, &att).decision.verdict, verdict::WAIT);
    env.advance(3_600);
    env.set_frozen(true);
    let owner = env.owner.insecure_clone();
    let err = env.release(0, &owner).unwrap_err();
    assert!(error_logs(&err).contains("VaultFrozen"), "{}", error_logs(&err));
    env.set_frozen(false);
    env.release(0, &owner).unwrap();
    assert_eq!(env.balance(&env.vendor_token), 800 * USDC);
}

#[test]
fn daily_limit_resets_next_utc_day() {
    let mut env = Env::new();
    env.set_policy(Policy { daily_limit_usd: 1_000 * USD, ..default_policy() });
    let att = env.fresh_att();
    assert_eq!(env.pay(500 * USDC, &att).decision.verdict, verdict::ALLOW);
    assert_eq!(env.pay(500 * USDC, &att).decision.verdict, verdict::ALLOW);
    assert_block(&env.pay(1 * USDC, &att), reason::OVER_DAILY);

    // Still the same UTC day 11h later (T0 is noon) → still blocked.
    env.advance(11 * 3_600);
    let att = env.fresh_att();
    assert_block(&env.pay(1 * USDC, &att), reason::OVER_DAILY);

    // Cross midnight UTC → budget resets.
    env.advance(2 * 3_600);
    let att = env.fresh_att();
    assert_eq!(env.pay(500 * USDC, &att).decision.verdict, verdict::ALLOW);
    let v = env.vault_state();
    assert_eq!(v.spent_today_usd, 500 * USD);
    assert_eq!(v.day_start, (T0 / DAY + 1) * DAY);
}

// ---------------------------------------------------------------------------
// Access control & integrity
// ---------------------------------------------------------------------------

#[test]
fn tampered_attestation_fails_signature_check() {
    let mut env = Env::new();
    let att = env.fresh_att();
    let oracle = env.oracle.insecure_clone();
    let agent = env.agent.insecure_clone();
    let (dest, dt) = (env.vendor.pubkey(), env.vendor_token);
    let ixs = vec![
        ed25519_ix(&oracle, &att.message(), true),
        env.request_ix(10 * USDC, kind::PAY, &dest, &dt, &agent.pubkey()),
    ];
    let err = env.send(&ixs, &[&agent]).unwrap_err();
    println!("TAMPER ERR: {:?}", err.err);
    assert!(format!("{:?}", err.err).contains("InstructionError(0"), "{}", error_logs(&err));
    assert_eq!(env.balance(&env.vendor_token), 0);
}

#[test]
fn only_agent_can_request() {
    let mut env = Env::new();
    let att = env.fresh_att();
    let oracle = env.oracle.insecure_clone();
    let owner = env.owner.insecure_clone();
    let (dest, dt) = (env.vendor.pubkey(), env.vendor_token);
    let ixs = vec![
        ed25519_ix(&oracle, &att.message(), false),
        env.request_ix(10 * USDC, kind::PAY, &dest, &dt, &owner.pubkey()),
    ];
    let err = env.send(&ixs, &[&owner]).unwrap_err();
    assert!(error_logs(&err).contains("ConstraintHasOne"), "{}", error_logs(&err));
}

#[test]
fn only_owner_can_change_policy() {
    let mut env = Env::new();
    let impostor = Keypair::new();
    env.svm.airdrop(&impostor.pubkey(), 1_000_000_000).unwrap();
    let ix = anchor_ix(
        syn_vault::accounts::OwnerOnly { owner: to_pk(&impostor.pubkey()), vault: to_pk(&env.vault) },
        syn_vault::instruction::SetFrozen { frozen: true },
    );
    assert!(env.send(&[ix], &[&impostor]).is_err());
    assert!(!env.vault_state().frozen);
}

#[test]
fn allowlist_capped_at_16() {
    let mut env = Env::new();
    let list: Vec<APubkey> = (0..17).map(|i| APubkey::new_from_array([i as u8 + 1; 32])).collect();
    let err = env.set_allowlist(list).unwrap_err();
    assert!(error_logs(&err).contains("AllowlistTooLong"), "{}", error_logs(&err));
    let list: Vec<APubkey> = (0..16).map(|i| APubkey::new_from_array([i as u8 + 1; 32])).collect();
    env.set_allowlist(list).unwrap();
    assert_eq!(env.vault_state().allowlist.len(), 16);
}

// ---------------------------------------------------------------------------
// Cross-language: attestation produced by the Node oracle code
// ---------------------------------------------------------------------------

/// `tests/fixtures/oracle_attestation.json` is written by
/// `npm run fixture -w oracle` using oracle/src/attestation.ts. Replaying it
/// here proves the Node signer and the on-chain parser agree byte-for-byte.
#[test]
fn node_oracle_attestation_is_accepted_onchain() {
    use std::str::FromStr;
    let fx: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/oracle_attestation.json")).unwrap();
    let mut env = Env::new();
    env.set_time(fx["ts"].as_i64().unwrap());

    let oracle = APubkey::from_str(fx["oracle_pubkey"].as_str().unwrap()).unwrap();
    let agent = to_pk(&env.agent.pubkey());
    env.owner_only(syn_vault::instruction::SetKeys { agent, oracle }).unwrap();

    let hex = fx["ed25519_ix_data_hex"].as_str().unwrap();
    let data: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect();
    let ed_ix = Instruction {
        program_id: to_addr(&syn_vault::ED25519_PROGRAM_ID),
        accounts: vec![],
        data,
    };
    let (dest, dt) = (env.desk.pubkey(), env.desk_token);
    let agent_kp = env.agent.insecure_clone();
    let req = env.request_ix(100 * USDC, kind::BUY, &dest, &dt, &agent_kp.pubkey());
    let meta = env
        .send(&[ed_ix, req], &[&agent_kp])
        .unwrap_or_else(|e| panic!("{}", error_logs(&e)));
    let d = decision_from_logs(&meta.logs);

    assert_eq!((d.verdict, d.reason_code), (verdict::ALLOW, reason::OK));
    assert_eq!(d.asset_mint, APubkey::from_str(fx["mint"].as_str().unwrap()).unwrap());
    assert_eq!(d.price, fx["price_usd_e6"].as_u64().unwrap());
    assert_eq!(d.usdc_price, fx["usdc_price_e6"].as_u64().unwrap());
    assert_eq!(d.change_24h_bps, fx["change_24h_bps"].as_i64().unwrap());
    // 100 USDC at $0.9998 = $99.98
    assert_eq!(d.usd_value, 99_980_000);
    assert_eq!(env.balance(&env.desk_token), 100 * USDC);
}
