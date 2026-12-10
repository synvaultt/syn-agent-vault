//! Syn Agent Vault — the vault that says no to your AI agent.
//!
//! A team funds this vault with a USDC-like SPL token and hands an AI agent a
//! signer key. Every outflow the agent requests must carry a fresh ed25519
//! price attestation (CoinGecko data signed by the team's oracle). The program
//! evaluates the policy in USD terms and returns one of three verdicts:
//!
//! * ALLOW — tokens move immediately,
//! * WAIT  — a `Pending` timelocked transfer is created (owner can cancel),
//! * BLOCK — nothing moves, but the instruction *succeeds* so the refusal and
//!   its reason code are recorded on-chain in a `Decision` event.
//!
//! All USD amounts are micro-USD (1 USD = 1_000_000).

use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use anchor_lang::system_program::{self, CreateAccount};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("7GLDBmFi3LjKatXbfH42EJBSCmMXj2sgVCRtjQRZ7ZSc");

pub const MAX_ALLOWLIST: usize = 16;
/// Attestations older (or further in the future) than this are STALE_PRICE.
pub const MAX_PRICE_AGE_SECS: i64 = 60;
pub const SECONDS_PER_DAY: i64 = 86_400;
/// Native ed25519 signature-verification precompile.
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

/// Signed attestation message, 64 bytes, little-endian:
/// `mint[32] | price_usd_e6 u64 | usdc_price_e6 u64 | change_24h_bps i64 | ts i64`
pub const ATTESTATION_LEN: usize = 64;

pub mod verdict {
    pub const ALLOW: u8 = 0;
    pub const WAIT: u8 = 1;
    pub const BLOCK: u8 = 2;
}

pub mod reason {
    pub const OK: u8 = 0;
    pub const FROZEN: u8 = 1;
    pub const DEPEG: u8 = 2;
    pub const NOT_ALLOWLISTED: u8 = 3;
    pub const OVER_TX_LIMIT: u8 = 4;
    pub const OVER_DAILY: u8 = 5;
    pub const FALLING_KNIFE: u8 = 6;
    pub const STALE_PRICE: u8 = 7;
    pub const BAD_ORACLE: u8 = 8;
    pub const TIMELOCK: u8 = 9;
}

pub mod kind {
    /// Pay an invoice / vendor.
    pub const PAY: u8 = 0;
    /// Spend USDC to buy the attested asset (falling-knife check applies).
    pub const BUY: u8 = 1;
}

#[program]
pub mod syn_vault {
    use super::*;

    pub fn init_vault(
        ctx: Context<InitVault>,
        policy: Policy,
        agent: Pubkey,
        oracle: Pubkey,
    ) -> Result<()> {
        policy.validate()?;
        let now = Clock::get()?.unix_timestamp;
        let vault = &mut ctx.accounts.vault;
        vault.owner = ctx.accounts.owner.key();
        vault.agent = agent;
        vault.oracle = oracle;
        vault.mint = ctx.accounts.mint.key();
        vault.mint_decimals = ctx.accounts.mint.decimals;
        vault.token_account = ctx.accounts.vault_token.key();
        vault.apply_policy(&policy);
        vault.spent_today_usd = 0;
        vault.day_start = day_floor(now);
        vault.frozen = false;
        vault.next_request_id = 0;
        vault.allowlist = Vec::new();
        vault.bump = ctx.bumps.vault;
        Ok(())
    }

    pub fn set_policy(ctx: Context<OwnerOnly>, policy: Policy) -> Result<()> {
        policy.validate()?;
        ctx.accounts.vault.apply_policy(&policy);
        Ok(())
    }

    pub fn set_frozen(ctx: Context<OwnerOnly>, frozen: bool) -> Result<()> {
        ctx.accounts.vault.frozen = frozen;
        Ok(())
    }

    pub fn set_allowlist(ctx: Context<OwnerOnly>, allowlist: Vec<Pubkey>) -> Result<()> {
        require!(allowlist.len() <= MAX_ALLOWLIST, VaultError::AllowlistTooLong);
        ctx.accounts.vault.allowlist = allowlist;
        Ok(())
    }

    /// Rotate the agent or oracle key (e.g. after a compromise).
    pub fn set_keys(ctx: Context<OwnerOnly>, agent: Pubkey, oracle: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.agent = agent;
        vault.oracle = oracle;
        Ok(())
    }

    /// Agent-only. Must be immediately preceded by an ed25519 precompile
    /// instruction carrying the oracle's price attestation. A BLOCK verdict
    /// returns Ok so the refusal is recorded on-chain.
    pub fn request_transfer(ctx: Context<RequestTransfer>, amount: u64, kind: u8) -> Result<()> {
        require!(amount > 0, VaultError::InvalidAmount);
        require!(kind <= kind::BUY, VaultError::InvalidKind);

        let now = Clock::get()?.unix_timestamp;
        let vault_key = ctx.accounts.vault.key();
        let dest = ctx.accounts.dest.key();
        let attestation = read_attestation(&ctx.accounts.instructions);

        let vault = &mut ctx.accounts.vault;
        vault.roll_day(now);
        let request_id = vault.next_request_id;
        vault.next_request_id = request_id.checked_add(1).ok_or(VaultError::MathOverflow)?;

        let eval = evaluate(vault, attestation.as_ref(), now, amount, kind, &dest)?;

        let mut pending_key: Option<Pubkey> = None;
        match eval.verdict {
            verdict::ALLOW => {
                check_dest_token(&ctx.accounts.dest_token, &vault.mint, &dest)?;
                vault.spent_today_usd = vault
                    .spent_today_usd
                    .checked_add(eval.usd)
                    .ok_or(VaultError::MathOverflow)?;
                let owner = vault.owner;
                let bump = [vault.bump];
                let seeds: &[&[u8]] = &[b"vault", owner.as_ref(), &bump];
                token::transfer(
                    CpiContext::new_with_signer(
                        token::ID,
                        Transfer {
                            from: ctx.accounts.vault_token.to_account_info(),
                            to: ctx.accounts.dest_token.to_account_info(),
                            authority: vault.to_account_info(),
                        },
                        &[seeds],
                    ),
                    amount,
                )?;
            }
            verdict::WAIT => {
                check_dest_token(&ctx.accounts.dest_token, &vault.mint, &dest)?;
                // Reserve the amount against today's budget; `cancel` refunds it.
                vault.spent_today_usd = vault
                    .spent_today_usd
                    .checked_add(eval.usd)
                    .ok_or(VaultError::MathOverflow)?;
                let unlock_at = now
                    .checked_add(vault.timelock_secs)
                    .ok_or(VaultError::MathOverflow)?;
                let pending = Pending {
                    vault: vault_key,
                    request_id,
                    payer: ctx.accounts.agent.key(),
                    dest,
                    dest_token: ctx.accounts.dest_token.key(),
                    amount,
                    usd: eval.usd,
                    day_start: vault.day_start,
                    unlock_at,
                    bump: ctx.bumps.pending,
                };
                create_pending(
                    &ctx.accounts.pending,
                    &ctx.accounts.agent,
                    &vault_key,
                    request_id,
                    ctx.bumps.pending,
                    &pending,
                )?;
                pending_key = Some(ctx.accounts.pending.key());
            }
            _ => {}
        }

        emit!(Decision {
            vault: vault_key,
            request_id,
            kind,
            verdict: eval.verdict,
            reason_code: eval.reason,
            amount,
            dest,
            usd_value: eval.usd,
            price: attestation.as_ref().map_or(0, |a| a.price_usd_e6),
            usdc_price: attestation.as_ref().map_or(0, |a| a.usdc_price_e6),
            change_24h_bps: attestation.as_ref().map_or(0, |a| a.change_24h_bps),
            asset_mint: attestation.as_ref().map_or(Pubkey::default(), |a| a.mint),
            pending: pending_key,
            ts: now,
        });
        Ok(())
    }

    /// Anyone can release a matured pending transfer. Re-checks that the
    /// vault is not frozen and the destination is still allowlisted.
    pub fn release(ctx: Context<Release>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let vault = &ctx.accounts.vault;
        let pending = &ctx.accounts.pending;
        require!(!vault.frozen, VaultError::VaultFrozen);
        require!(now >= pending.unlock_at, VaultError::StillLocked);
        require!(vault.allowlist.contains(&pending.dest), VaultError::NotAllowlisted);

        let owner = vault.owner;
        let bump = [vault.bump];
        let seeds: &[&[u8]] = &[b"vault", owner.as_ref(), &bump];
        token::transfer(
            CpiContext::new_with_signer(
                token::ID,
                Transfer {
                    from: ctx.accounts.vault_token.to_account_info(),
                    to: ctx.accounts.dest_token.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            pending.amount,
        )?;

        emit!(PendingResolved {
            vault: ctx.accounts.vault.key(),
            request_id: pending.request_id,
            released: true,
            amount: pending.amount,
            usd: pending.usd,
            ts: now,
        });
        Ok(())
    }

    /// Owner cancels a pending transfer; its reservation is refunded to
    /// today's budget if it was made today.
    pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pending = &ctx.accounts.pending;
        let vault = &mut ctx.accounts.vault;
        vault.roll_day(now);
        if pending.day_start == vault.day_start {
            vault.spent_today_usd = vault.spent_today_usd.saturating_sub(pending.usd);
        }
        emit!(PendingResolved {
            vault: vault.key(),
            request_id: pending.request_id,
            released: false,
            amount: pending.amount,
            usd: pending.usd,
            ts: now,
        });
        Ok(())
    }

    /// Owner pulls funds back out of the vault (no policy applies to the owner).
    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        let vault = &ctx.accounts.vault;
        let owner = vault.owner;
        let bump = [vault.bump];
        let seeds: &[&[u8]] = &[b"vault", owner.as_ref(), &bump];
        token::transfer(
            CpiContext::new_with_signer(
                token::ID,
                Transfer {
                    from: ctx.accounts.vault_token.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )
    }
}

// ---------------------------------------------------------------------------
// Policy evaluation
// ---------------------------------------------------------------------------

pub struct Evaluation {
    pub verdict: u8,
    pub reason: u8,
    pub usd: u64,
}

fn evaluate(
    vault: &Vault,
    attestation: Option<&Attestation>,
    now: i64,
    amount: u64,
    kind: u8,
    dest: &Pubkey,
) -> Result<Evaluation> {
    let usd = match attestation {
        Some(a) => usd_value(amount, a.usdc_price_e6, vault.mint_decimals)?,
        None => 0,
    };
    let block = |reason| Ok(Evaluation { verdict: verdict::BLOCK, reason, usd });

    if vault.frozen {
        return block(reason::FROZEN);
    }
    let a = match attestation {
        Some(a) if a.signer == vault.oracle => a,
        _ => return block(reason::BAD_ORACLE),
    };
    if (now - a.ts).abs() > MAX_PRICE_AGE_SECS {
        return block(reason::STALE_PRICE);
    }
    if a.usdc_price_e6 < vault.depeg_floor {
        return block(reason::DEPEG);
    }
    if !vault.allowlist.contains(dest) {
        return block(reason::NOT_ALLOWLISTED);
    }
    if usd > vault.per_tx_limit_usd {
        return block(reason::OVER_TX_LIMIT);
    }
    let after = vault.spent_today_usd.checked_add(usd).ok_or(VaultError::MathOverflow)?;
    if after > vault.daily_limit_usd {
        return block(reason::OVER_DAILY);
    }
    if kind == kind::BUY && a.change_24h_bps < -(vault.max_drop_bps as i64) {
        return block(reason::FALLING_KNIFE);
    }
    if usd > vault.big_usd {
        return Ok(Evaluation { verdict: verdict::WAIT, reason: reason::TIMELOCK, usd });
    }
    Ok(Evaluation { verdict: verdict::ALLOW, reason: reason::OK, usd })
}

/// `amount` (raw token units) × `usdc_price_e6` → micro-USD.
fn usd_value(amount: u64, usdc_price_e6: u64, decimals: u8) -> Result<u64> {
    let scale = 10u128.checked_pow(decimals as u32).ok_or(VaultError::MathOverflow)?;
    let v = (amount as u128)
        .checked_mul(usdc_price_e6 as u128)
        .ok_or(VaultError::MathOverflow)?
        / scale;
    u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
}

fn day_floor(ts: i64) -> i64 {
    ts - ts.rem_euclid(SECONDS_PER_DAY)
}

// ---------------------------------------------------------------------------
// Attestation (ed25519 precompile introspection)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Attestation {
    pub signer: Pubkey,
    pub mint: Pubkey,
    pub price_usd_e6: u64,
    pub usdc_price_e6: u64,
    pub change_24h_bps: i64,
    pub ts: i64,
}

impl Attestation {
    pub fn parse(signer: Pubkey, msg: &[u8]) -> Option<Self> {
        if msg.len() != ATTESTATION_LEN {
            return None;
        }
        let u = |o: usize| u64::from_le_bytes(msg[o..o + 8].try_into().unwrap());
        let i = |o: usize| i64::from_le_bytes(msg[o..o + 8].try_into().unwrap());
        Some(Self {
            signer,
            mint: Pubkey::new_from_array(msg[0..32].try_into().unwrap()),
            price_usd_e6: u(32),
            usdc_price_e6: u(40),
            change_24h_bps: i(48),
            ts: i(56),
        })
    }
}

/// Reads the ed25519 precompile instruction immediately before this one.
/// The precompile has already verified the signature (the whole transaction
/// fails otherwise), so here we only extract *which* key signed *what*.
/// Returns None when the instruction is missing or malformed → BAD_ORACLE.
fn read_attestation(ix_sysvar: &AccountInfo) -> Option<Attestation> {
    let current = load_current_index_checked(ix_sysvar).ok()?;
    if current == 0 {
        return None;
    }
    let ix = load_instruction_at_checked(current as usize - 1, ix_sysvar).ok()?;
    if ix.program_id != ED25519_PROGRAM_ID {
        return None;
    }
    let d = &ix.data;
    // [num_signatures u8, padding u8, 7 × u16 offsets]
    if d.len() < 16 || d[0] != 1 {
        return None;
    }
    let rd = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]);
    let (sig_ix, pk_off, pk_ix) = (rd(4), rd(6) as usize, rd(8));
    let (msg_off, msg_len, msg_ix) = (rd(10) as usize, rd(12) as usize, rd(14));
    // All data must live inside the precompile instruction itself, otherwise
    // the verified bytes could differ from the bytes we read here.
    if sig_ix != u16::MAX || pk_ix != u16::MAX || msg_ix != u16::MAX {
        return None;
    }
    if msg_len != ATTESTATION_LEN {
        return None;
    }
    let pk: [u8; 32] = d.get(pk_off..pk_off + 32)?.try_into().ok()?;
    let msg = d.get(msg_off..msg_off + msg_len)?;
    Attestation::parse(Pubkey::new_from_array(pk), msg)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn check_dest_token(dest_token: &UncheckedAccount, mint: &Pubkey, dest: &Pubkey) -> Result<()> {
    require_keys_eq!(*dest_token.owner, token::ID, VaultError::InvalidDestToken);
    let data = dest_token.try_borrow_data()?;
    let acct = TokenAccount::try_deserialize(&mut &data[..])
        .map_err(|_| error!(VaultError::InvalidDestToken))?;
    require_keys_eq!(acct.mint, *mint, VaultError::InvalidDestToken);
    require_keys_eq!(acct.owner, *dest, VaultError::InvalidDestToken);
    Ok(())
}

fn create_pending<'info>(
    pending_info: &UncheckedAccount<'info>,
    payer: &Signer<'info>,
    vault_key: &Pubkey,
    request_id: u64,
    bump: u8,
    pending: &Pending,
) -> Result<()> {
    let space = 8 + Pending::INIT_SPACE;
    let lamports = Rent::get()?.minimum_balance(space);
    let id = request_id.to_le_bytes();
    let seeds: &[&[u8]] = &[b"pending", vault_key.as_ref(), &id, &[bump]];
    system_program::create_account(
        CpiContext::new_with_signer(
            system_program::ID,
            CreateAccount {
                from: payer.to_account_info(),
                to: pending_info.to_account_info(),
            },
            &[seeds],
        ),
        lamports,
        space as u64,
        &crate::ID,
    )?;
    let mut data = pending_info.try_borrow_mut_data()?;
    let mut writer: &mut [u8] = &mut data;
    pending.try_serialize(&mut writer)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq)]
pub struct Policy {
    pub per_tx_limit_usd: u64,
    pub daily_limit_usd: u64,
    /// Above this USD value a payment goes to WAIT (timelock).
    pub big_usd: u64,
    pub timelock_secs: i64,
    /// No BUY of an asset down more than this in 24h (basis points).
    pub max_drop_bps: u16,
    /// USDC price floor in micro-USD (e.g. 985_000 = $0.985).
    pub depeg_floor: u64,
}

impl Policy {
    fn validate(&self) -> Result<()> {
        require!(self.timelock_secs >= 0, VaultError::InvalidPolicy);
        require!(self.max_drop_bps <= 10_000, VaultError::InvalidPolicy);
        require!(self.per_tx_limit_usd <= self.daily_limit_usd, VaultError::InvalidPolicy);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub oracle: Pubkey,
    pub mint: Pubkey,
    pub token_account: Pubkey,
    pub mint_decimals: u8,
    pub per_tx_limit_usd: u64,
    pub daily_limit_usd: u64,
    pub big_usd: u64,
    pub timelock_secs: i64,
    pub max_drop_bps: u16,
    pub depeg_floor: u64,
    pub spent_today_usd: u64,
    pub day_start: i64,
    pub frozen: bool,
    pub next_request_id: u64,
    pub bump: u8,
    #[max_len(16)]
    pub allowlist: Vec<Pubkey>,
}

impl Vault {
    fn apply_policy(&mut self, p: &Policy) {
        self.per_tx_limit_usd = p.per_tx_limit_usd;
        self.daily_limit_usd = p.daily_limit_usd;
        self.big_usd = p.big_usd;
        self.timelock_secs = p.timelock_secs;
        self.max_drop_bps = p.max_drop_bps;
        self.depeg_floor = p.depeg_floor;
    }

    fn roll_day(&mut self, now: i64) {
        let today = day_floor(now);
        if today > self.day_start {
            self.day_start = today;
            self.spent_today_usd = 0;
        }
    }
}

#[account]
#[derive(InitSpace)]
pub struct Pending {
    pub vault: Pubkey,
    pub request_id: u64,
    /// Who paid rent; refunded when the pending account closes.
    pub payer: Pubkey,
    pub dest: Pubkey,
    pub dest_token: Pubkey,
    pub amount: u64,
    pub usd: u64,
    pub day_start: i64,
    pub unlock_at: i64,
    pub bump: u8,
}

// ---------------------------------------------------------------------------
// Events & errors
// ---------------------------------------------------------------------------

#[event]
pub struct Decision {
    pub vault: Pubkey,
    pub request_id: u64,
    pub kind: u8,
    pub verdict: u8,
    pub reason_code: u8,
    pub amount: u64,
    pub dest: Pubkey,
    pub usd_value: u64,
    pub price: u64,
    pub usdc_price: u64,
    pub change_24h_bps: i64,
    pub asset_mint: Pubkey,
    pub pending: Option<Pubkey>,
    pub ts: i64,
}

#[event]
pub struct PendingResolved {
    pub vault: Pubkey,
    pub request_id: u64,
    pub released: bool,
    pub amount: u64,
    pub usd: u64,
    pub ts: i64,
}

#[error_code]
pub enum VaultError {
    #[msg("Allowlist holds at most 16 addresses")]
    AllowlistTooLong,
    #[msg("Invalid policy parameters")]
    InvalidPolicy,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Unknown request kind")]
    InvalidKind,
    #[msg("Destination token account does not match mint/destination")]
    InvalidDestToken,
    #[msg("Vault is frozen")]
    VaultFrozen,
    #[msg("Pending transfer is still timelocked")]
    StillLocked,
    #[msg("Destination is no longer allowlisted")]
    NotAllowlisted,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [b"vault", owner.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(
        init,
        payer = owner,
        associated_token::mint = mint,
        associated_token::authority = vault
    )]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner, seeds = [b"vault", owner.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct RequestTransfer<'info> {
    #[account(mut)]
    pub agent: Signer<'info>,
    #[account(mut, has_one = agent)]
    pub vault: Account<'info, Vault>,
    #[account(mut, address = vault.token_account)]
    pub vault_token: Account<'info, TokenAccount>,
    /// CHECK: destination wallet; checked against the allowlist by policy.
    pub dest: UncheckedAccount<'info>,
    /// CHECK: validated (mint + owner == dest) only on ALLOW/WAIT, so that a
    /// BLOCK to an address without a token account is still recorded.
    #[account(mut)]
    pub dest_token: UncheckedAccount<'info>,
    /// CHECK: created by the program only on WAIT.
    #[account(
        mut,
        seeds = [b"pending", vault.key().as_ref(), &vault.next_request_id.to_le_bytes()],
        bump
    )]
    pub pending: UncheckedAccount<'info>,
    /// CHECK: instructions sysvar, address-checked.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Release<'info> {
    pub vault: Account<'info, Vault>,
    #[account(
        mut,
        has_one = vault,
        has_one = payer,
        has_one = dest_token,
        close = payer,
        seeds = [b"pending", vault.key().as_ref(), &pending.request_id.to_le_bytes()],
        bump = pending.bump
    )]
    pub pending: Account<'info, Pending>,
    /// CHECK: rent refund target, must equal pending.payer.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    #[account(mut, address = vault.token_account)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut)]
    pub dest_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Cancel<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(
        mut,
        has_one = vault,
        has_one = payer,
        close = payer,
        seeds = [b"pending", vault.key().as_ref(), &pending.request_id.to_le_bytes()],
        bump = pending.bump
    )]
    pub pending: Account<'info, Pending>,
    /// CHECK: rent refund target, must equal pending.payer.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(mut, address = vault.token_account)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = vault.mint)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
