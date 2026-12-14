// Prints the vault exactly as stored on-chain (decoded Vault account + token balance).
//
//   npm run vault -w scripts                 # cluster from RPC_URL (.env)
//   RPC_URL=http://127.0.0.1:8899 npm run vault -w scripts

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { ROOT, decodeVault, explorerAddress, usd } from "./lib/syn-vault.ts";

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* optional */
}
const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const CLUSTER = RPC_URL.includes("devnet") ? "devnet" : /localhost|127\.0\.0\.1/.test(RPC_URL) ? "localnet" : "custom";

async function main() {
  const dep = JSON.parse(readFileSync(resolve(ROOT, `deployments/${CLUSTER}.json`), "utf8"));
  const conn = new Connection(RPC_URL, "confirmed");
  const vault = new PublicKey(dep.vault);
  const info = await conn.getAccountInfo(vault);
  if (!info) throw new Error(`vault ${dep.vault} not found on ${CLUSTER}`);
  const v = decodeVault(info.data);
  const bal = await getAccount(conn, v.token_account);
  const names = new Map<string, string>(dep.payees.map((p: { address: string; name: string }) => [p.address, p.name]));
  const day = new Date(Number(v.day_start) * 1000).toISOString().slice(0, 10);

  const row = (k: string, val: string) => console.log(`  ${k.padEnd(18)} ${val}`);
  console.log(`Syn vault on ${CLUSTER}  (owner: ${info.owner.toBase58()} program)`);
  row("vault (PDA)", vault.toBase58());
  row("owner", v.owner.toBase58());
  row("agent", v.agent.toBase58());
  row("oracle", v.oracle.toBase58());
  row("mint", `${v.mint.toBase58()} (${v.mint_decimals} decimals, priced as mainnet USDC)`);
  row("token account", v.token_account.toBase58());
  row("balance", `${usd(bal.amount)} test USDC`);
  row("frozen", String(v.frozen));
  console.log("  policy");
  row("  per-tx limit", usd(v.per_tx_limit_usd));
  row("  daily limit", usd(v.daily_limit_usd));
  row("  WAIT above", `${usd(v.big_usd)} → timelock ${v.timelock_secs}s`);
  row("  max 24h drop", `${v.max_drop_bps / 100}% (BUY only)`);
  row("  depeg floor", `USDC ≥ $${Number(v.depeg_floor) / 1e6}`);
  row("spent today", `${usd(v.spent_today_usd)} (UTC day ${day})`);
  row("requests so far", String(v.next_request_id));
  console.log(`  allowlist (${v.allowlist.length}/16)`);
  for (const k of v.allowlist) row("", `${k.toBase58()}  ${names.get(k.toBase58()) ?? ""}`);
  row("not allowlisted", `${dep.attacker.address}  (demo attacker)`);
  console.log(`  ${explorerAddress(vault, RPC_URL)}`);
}

main().catch((e) => {
  console.error(`✗ ${(e as Error).message}`);
  process.exit(1);
});
