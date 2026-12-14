// Local end-to-end setup against solana-test-validator (no devnet SOL needed).
//
//   solana-test-validator --reset --ledger test-ledger     # in another terminal
//   npm run setup-local -w scripts
//
// 1. Checks the local validator is up and airdrops SOL to the owner wallet.
// 2. Deploys target/deploy/syn_vault.so at the program ID if it is not there yet.
// 3. Creates the oracle and agent keypairs in keys/ if missing (mode 0600).
// 4. Runs the same idempotent flow as setup-devnet (test USDC mint, vault with
//    the demo policy, allowlisted payees, 10,000 test USDC in the vault),
//    writing deployments/localnet.json.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Connection, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { ROOT, programId } from "./lib/syn-vault.ts";
import { loadKeypair, loadOrCreateKeypair } from "./lib/keys.ts";

const RPC_URL = process.env.LOCAL_RPC_URL || "http://127.0.0.1:8899";
// Must be set before setup-devnet.ts is imported (it reads env at load time;
// values already in process.env win over .env).
process.env.RPC_URL = RPC_URL;

const OWNER_KEYPAIR = process.env.OWNER_KEYPAIR || "~/.config/solana/id.json";
const SO = resolve(ROOT, "target/deploy/syn_vault.so");
const PROGRAM_KEYPAIR = [resolve(ROOT, "target/deploy/syn_vault-keypair.json"), resolve(ROOT, "keys/syn_vault-program-keypair.json")].find(existsSync);

async function main() {
  const conn = new Connection(RPC_URL, "confirmed");
  console.log(`Syn Agent Vault — local setup (${RPC_URL})`);

  // [L1] Validator + owner SOL.
  try {
    await conn.getVersion();
  } catch {
    throw new Error(`no validator at ${RPC_URL}. Start one with: solana-test-validator --reset --ledger test-ledger`);
  }
  const owner = loadKeypair(OWNER_KEYPAIR);
  if ((await conn.getBalance(owner.publicKey)) < 5 * LAMPORTS_PER_SOL) {
    const sig = await conn.requestAirdrop(owner.publicKey, 10 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
  }
  console.log(`[L1] owner ${owner.publicKey.toBase58()} · ${(await conn.getBalance(owner.publicKey)) / LAMPORTS_PER_SOL} SOL (local)`);

  // [L2] Program.
  const pid = programId();
  if ((await conn.getAccountInfo(pid))?.executable) {
    console.log(`[L2] program ${pid.toBase58()} already deployed`);
  } else {
    if (!existsSync(SO)) throw new Error("target/deploy/syn_vault.so missing. Run `anchor build` first.");
    if (!PROGRAM_KEYPAIR) throw new Error("program keypair missing (target/deploy/syn_vault-keypair.json)");
    if (loadKeypair(PROGRAM_KEYPAIR).publicKey.toBase58() !== pid.toBase58()) {
      throw new Error(`program keypair does not match ${pid.toBase58()}`);
    }
    console.log(`[L2] deploying ${pid.toBase58()}…`);
    const out = execFileSync(
      "solana",
      ["program", "deploy", SO, "--program-id", PROGRAM_KEYPAIR, "--keypair", OWNER_KEYPAIR.replace(/^~/, process.env.HOME ?? "~"), "--url", RPC_URL],
      { encoding: "utf8" },
    );
    console.log(out.trim().replace(/^/gm, "     "));
  }

  // [L3] Oracle + agent keys (the vault is bound to these pubkeys).
  for (const [name, path] of [
    ["oracle", process.env.ORACLE_KEYPAIR || "keys/oracle-keypair.json"],
    ["agent", process.env.AGENT_KEYPAIR || "keys/agent-keypair.json"],
  ] as const) {
    const { kp, created } = loadOrCreateKeypair(resolve(ROOT, path));
    console.log(`[L3] ${name.padEnd(6)} ${kp.publicKey.toBase58()}${created ? `  (created ${path})` : ""}`);
  }

  // [L4] Shared setup flow.
  console.log("[L4] running vault setup…");
  await import("./setup-devnet.ts");
}

main().catch((e) => {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
});
