// One-shot, idempotent devnet setup for the Syn Agent Vault demo.
//
//   npm run setup-devnet -w scripts -- [--dry-run] [--airdrop] [--fund=10000] [--agent-sol=0.02]
//
// 1. Loads the owner (deploy wallet) and creates keys/agent-keypair.json if missing.
// 2. Creates a 6-decimal test USDC mint on devnet (owner is mint authority).
// 3. Inits the vault with the demo policy, agent key and oracle key.
// 4. Allowlists the demo payees (3 vendors + a swap desk) and creates their token accounts.
// 5. Mints test USDC into the vault and sends the agent a little SOL for fees.
// 6. Records mint → mainnet USDC (priced_as) so the oracle prices the test mint via CoinGecko.
// 7. Writes public addresses to deployments/<cluster>.json (no secrets, no RPC URL).
//
// Every step checks chain state first, so re-running only does what is missing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  MINT_SIZE,
  ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptMint,
} from "@solana/spl-token";
import {
  type Policy,
  ROOT,
  decodeVault,
  explorerAddress,
  initVaultIx,
  programId,
  setAllowlistIx,
  setKeysIx,
  setPolicyIx,
  toUnits,
  usd,
  vaultPda,
  vaultTokenAddress,
} from "./lib/syn-vault.ts";
import { loadKeypair, loadOrCreateKeypair } from "./lib/keys.ts";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* .env is optional here */
}

const args = new Map(
  process.argv.slice(2).map((a) => {
    const s = a.replace(/^--/, "");
    const i = s.indexOf("=");
    return (i < 0 ? [s, "true"] : [s.slice(0, i), s.slice(i + 1)]) as [string, string];
  }),
);
const DRY = args.has("dry-run");
const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const CLUSTER = RPC_URL.includes("devnet") ? "devnet" : /localhost|127\.0\.0\.1/.test(RPC_URL) ? "localnet" : "custom";
const AIRDROP = args.has("airdrop") || CLUSTER === "localnet";
const FUND_USDC = args.get("fund") ?? "10000";
const AGENT_SOL = Number(args.get("agent-sol") ?? "0.02");
const DECIMALS = 6;

const OWNER_KEYPAIR = process.env.OWNER_KEYPAIR || "~/.config/solana/id.json";
const AGENT_KEYPAIR = resolve(ROOT, process.env.AGENT_KEYPAIR || "keys/agent-keypair.json");
const ORACLE_KEYPAIR = resolve(ROOT, process.env.ORACLE_KEYPAIR || "keys/oracle-keypair.json");
const TOKENS_JSON = resolve(ROOT, "oracle/tokens.json");
const DEPLOYMENT = resolve(ROOT, `deployments/${CLUSTER}.json`);

/** Demo policy (micro-USD). Small timelock so the WAIT → release path fits in a demo. */
const e6 = (dollars: number) => BigInt(Math.round(dollars * 1e6));
const POLICY: Policy = {
  per_tx_limit_usd: e6(1000),
  daily_limit_usd: e6(3000),
  big_usd: e6(500),
  timelock_secs: 600n,
  max_drop_bps: 1500, // no BUY of an asset down >15% in 24h
  depeg_floor: 985_000n, // USDC < $0.985 → freeze outflows
};

/** Demo payees. Only public keys matter on-chain; secrets are not kept. */
const PAYEE_NAMES = ["Acme Design Studio", "Nimbus Cloud Hosting", "Ledgerly Accounting", "Swap Desk"] as const;
/** City · team labels shown in the app's allowlist (display only; the chain stores addresses). */
const PAYEE_TEAMS: Record<(typeof PAYEE_NAMES)[number], string> = {
  "Acme Design Studio": "Lisbon · Design agency",
  "Nimbus Cloud Hosting": "Frankfurt · GPU hosting",
  "Ledgerly Accounting": "São Paulo · Bookkeeping",
  "Swap Desk": "Treasury · Token swaps (buys)",
};

interface Deployment {
  cluster: string;
  program_id: string;
  owner: string;
  agent: string;
  oracle: string;
  mint: string;
  mint_decimals: number;
  priced_as: string;
  vault: string;
  vault_token: string;
  policy: Record<keyof Policy, string>;
  payees: { name: string; address: string; token_account: string; team?: string }[];
  attacker: { name: string; address: string; note: string };
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const conn = new Connection(RPC_URL, "confirmed");
const log = (s: string) => console.log(s);
const step = (n: number, s: string) => log(`\n[${n}] ${s}`);
const sol = (lamports: number) => `${(lamports / LAMPORTS_PER_SOL).toFixed(6)} SOL`;

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[]) {
  if (DRY) return log(`    (dry-run) would send: ${label}`);
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
  log(`    ✓ ${label}  ${sig}`);
  return sig;
}

function readDeployment(): Partial<Deployment> {
  return existsSync(DEPLOYMENT) ? (JSON.parse(readFileSync(DEPLOYMENT, "utf8")) as Deployment) : {};
}

const policyJson = (p: Policy) =>
  Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])) as Record<keyof Policy, string>;

const samePolicy = (a: Policy, b: Policy) =>
  a.per_tx_limit_usd === b.per_tx_limit_usd &&
  a.daily_limit_usd === b.daily_limit_usd &&
  a.big_usd === b.big_usd &&
  a.timelock_secs === b.timelock_secs &&
  a.max_drop_bps === b.max_drop_bps &&
  a.depeg_floor === b.depeg_floor;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const pid = programId();
  log(`Syn Agent Vault setup — cluster: ${CLUSTER}${DRY ? " (dry run: nothing is sent)" : ""}`);
  log(`program: ${pid.toBase58()}`);

  // [0] Program must already be deployed.
  const prog = await conn.getAccountInfo(pid);
  if (!prog?.executable) {
    throw new Error(`program ${pid.toBase58()} is not deployed on ${CLUSTER}. Run \`anchor deploy --provider.cluster ${CLUSTER}\` first.`);
  }

  // [1] Keys.
  step(1, "Keys");
  const owner = loadKeypair(OWNER_KEYPAIR);
  const agentRes = DRY && !existsSync(AGENT_KEYPAIR) ? { kp: Keypair.generate(), created: true } : loadOrCreateKeypair(AGENT_KEYPAIR);
  const agent = agentRes.kp;
  const oracle = process.env.ORACLE_PUBKEY ? new PublicKey(process.env.ORACLE_PUBKEY) : loadKeypair(ORACLE_KEYPAIR).publicKey;
  log(`    owner  ${owner.publicKey.toBase58()}`);
  log(`    agent  ${agent.publicKey.toBase58()}${agentRes.created ? (DRY ? "  (would create keys/agent-keypair.json)" : "  (created keys/agent-keypair.json)") : ""}`);
  log(`    oracle ${oracle.toBase58()}`);

  const prev = readDeployment();
  const vault = vaultPda(owner.publicKey, pid);
  const vaultInfo = await conn.getAccountInfo(vault);
  let mint: PublicKey | null = vaultInfo ? decodeVault(vaultInfo.data).mint : prev.mint ? new PublicKey(prev.mint) : null;
  if (mint && !(await conn.getAccountInfo(mint))) mint = null; // e.g. stale file after a validator reset

  // Payees: reuse recorded addresses, else fresh ones.
  const payees = PAYEE_NAMES.map((name, i) => ({
    name,
    address: prev.payees?.[i]?.name === name ? new PublicKey(prev.payees[i].address) : Keypair.generate().publicKey,
  }));
  const attacker = prev.attacker ? new PublicKey(prev.attacker.address) : Keypair.generate().publicKey;

  // Cost estimate (rent for whatever does not exist yet + agent SOL + fees).
  const rentMint = await getMinimumBalanceForRentExemptMint(conn);
  const rentToken = await conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
  const rentVault = await conn.getMinimumBalanceForRentExemption(8 + 745);
  const agentBal = await conn.getBalance(agent.publicKey);
  const agentTopUp = Math.max(0, Math.round(AGENT_SOL * LAMPORTS_PER_SOL) - agentBal);
  let need = 12 * 5000 + agentTopUp;
  if (!mint) need += rentMint + rentToken * payees.length + rentVault + rentToken;
  else {
    if (!vaultInfo) need += rentVault + rentToken;
    for (const p of payees) {
      if (!(await conn.getAccountInfo(getAssociatedTokenAddressSync(mint, p.address)))) need += rentToken;
    }
  }

  // [2] SOL.
  step(2, "SOL balance");
  let bal = await conn.getBalance(owner.publicKey);
  log(`    owner balance ${sol(bal)} · this run needs ≈ ${sol(need)} (rent + agent fees + tx fees)`);
  if (bal < need) {
    if (!AIRDROP || DRY) {
      throw new Error(`not enough SOL: have ${sol(bal)}, need ≈ ${sol(need)}. Fund ${owner.publicKey.toBase58()} or pass --airdrop.`);
    }
    const ask = Math.min(2, Math.ceil((need - bal) / LAMPORTS_PER_SOL + 0.1));
    log(`    requesting airdrop of ${ask} SOL…`);
    try {
      const sig = await conn.requestAirdrop(owner.publicKey, ask * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
      bal = await conn.getBalance(owner.publicKey);
      log(`    ✓ airdrop ok, balance ${sol(bal)}`);
    } catch (e) {
      throw new Error(`airdrop failed (devnet faucet is rate-limited): ${(e as Error).message.split("\n")[0]}`);
    }
  }

  // [3] Test USDC mint.
  step(3, "Test USDC mint (devnet stand-in, priced as mainnet USDC)");
  if (mint) {
    log(`    ✓ exists ${mint.toBase58()}`);
  } else {
    const mintKp = Keypair.generate();
    mint = mintKp.publicKey;
    await send(
      `create mint ${mint.toBase58()}`,
      [
        SystemProgram.createAccount({
          fromPubkey: owner.publicKey,
          newAccountPubkey: mint,
          lamports: rentMint,
          space: MINT_SIZE,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(mint, DECIMALS, owner.publicKey, null),
      ],
      [owner, mintKp],
    );
  }

  // [4] Vault.
  step(4, "Vault");
  const vaultToken = vaultTokenAddress(vault, mint);
  if (!vaultInfo) {
    await send(`init_vault ${vault.toBase58()}`, [initVaultIx({ owner: owner.publicKey, mint, policy: POLICY, agent: agent.publicKey, oracle })], [owner]);
  } else {
    const vs = decodeVault(vaultInfo.data);
    log(`    ✓ exists ${vault.toBase58()}`);
    if (!vs.agent.equals(agent.publicKey) || !vs.oracle.equals(oracle)) {
      await send("set_keys (agent/oracle changed)", [setKeysIx(owner.publicKey, agent.publicKey, oracle)], [owner]);
    }
    if (!samePolicy(vs, POLICY)) await send("set_policy (demo policy)", [setPolicyIx(owner.publicKey, POLICY)], [owner]);
  }

  // [5] Payees: token accounts + allowlist.
  step(5, "Payees (allowlist + token accounts)");
  const payeeOut = payees.map((p) => ({ ...p, token: getAssociatedTokenAddressSync(mint, p.address) }));
  const missing = [];
  for (const p of payeeOut) if (!(await conn.getAccountInfo(p.token))) missing.push(p);
  if (missing.length) {
    await send(
      `create ${missing.length} payee token account(s)`,
      missing.map((p) => createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, p.token, p.address, mint)),
      [owner],
    );
  } else {
    log("    ✓ payee token accounts exist");
  }
  const current = vaultInfo ? decodeVault(vaultInfo.data).allowlist.map((k) => k.toBase58()) : [];
  const wanted = payees.map((p) => p.address.toBase58());
  if (current.length === wanted.length && current.every((k, i) => k === wanted[i])) {
    log("    ✓ allowlist up to date");
  } else {
    await send(`set_allowlist (${wanted.length} payees)`, [setAllowlistIx(owner.publicKey, payees.map((p) => p.address))], [owner]);
  }
  for (const p of payeeOut) log(`    ${p.name.padEnd(22)} ${p.address.toBase58()}`);
  log(`    attacker (NOT allowlisted) ${attacker.toBase58()}`);

  // [6] Funding.
  step(6, "Funding");
  const target = toUnits(FUND_USDC, DECIMALS);
  const have = DRY && !vaultInfo ? 0n : (await getAccount(conn, vaultToken).catch(() => null))?.amount ?? 0n;
  if (have >= target) {
    log(`    ✓ vault holds ${usd(have)} test USDC (target ${usd(target)})`);
  } else {
    await send(`mint ${usd(target - have)} test USDC into the vault`, [createMintToInstruction(mint, vaultToken, owner.publicKey, target - have)], [owner]);
  }
  if (agentTopUp > 0) {
    await send(
      `send ${sol(agentTopUp)} to agent for fees`,
      [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: agent.publicKey, lamports: agentTopUp })],
      [owner],
    );
  } else {
    log(`    ✓ agent has ${sol(agentBal)}`);
  }

  // [7] Oracle price mapping + deployment file.
  step(7, "Config files");
  const tokens = JSON.parse(readFileSync(TOKENS_JSON, "utf8")) as { usdc: string };
  log(`    test mint ${mint.toBase58()} is priced as mainnet USDC (oracle reads deployments/${CLUSTER}.json)`);

  const out: Deployment = {
    cluster: CLUSTER,
    program_id: pid.toBase58(),
    owner: owner.publicKey.toBase58(),
    agent: agent.publicKey.toBase58(),
    oracle: oracle.toBase58(),
    mint: mint.toBase58(),
    mint_decimals: DECIMALS,
    priced_as: tokens.usdc,
    vault: vault.toBase58(),
    vault_token: vaultToken.toBase58(),
    policy: policyJson(POLICY),
    payees: payeeOut.map((p) => ({ name: p.name, team: PAYEE_TEAMS[p.name as (typeof PAYEE_NAMES)[number]], address: p.address.toBase58(), token_account: p.token.toBase58() })),
    attacker: { name: "attacker (from injected invoice)", address: attacker.toBase58(), note: "Deliberately NOT allowlisted" },
    updated_at: new Date().toISOString(),
  };
  if (!DRY) {
    mkdirSync(resolve(ROOT, "deployments"), { recursive: true });
    writeFileSync(DEPLOYMENT, JSON.stringify(out, null, 2) + "\n");
  }
  log(`    ${DRY ? "(dry-run) would write" : "✓ wrote"} deployments/${CLUSTER}.json`);

  // Summary.
  if (!DRY) {
    const vs = decodeVault((await conn.getAccountInfo(vault))!.data);
    const vt = await getAccount(conn, vaultToken);
    log(`\nDone. Owner balance now ${sol(await conn.getBalance(owner.publicKey))}.`);
    log(`  vault        ${explorerAddress(vault, RPC_URL)}`);
    log(`  balance      ${usd(vt.amount)} test USDC`);
    log(`  policy       per-tx ${usd(vs.per_tx_limit_usd)} · daily ${usd(vs.daily_limit_usd)} · WAIT above ${usd(vs.big_usd)} (${vs.timelock_secs}s) · max 24h drop ${vs.max_drop_bps / 100}% · depeg floor $${Number(vs.depeg_floor) / 1e6}`);
    log(`  allowlist    ${vs.allowlist.length} payees · frozen: ${vs.frozen}`);
  }
}

main().catch((e) => {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
});
