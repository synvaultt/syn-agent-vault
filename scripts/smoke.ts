// End-to-end smoke test: oracle attestation → request_transfer as the agent.
// Requires the oracle running (npm start -w oracle) and setup-devnet done.
//
//   npm run smoke -w scripts -- [--amount=1] [--to=0|attacker] [--kind=pay|buy] [--asset=SOL]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Connection, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  KIND,
  ROOT,
  decodeVault,
  ed25519IxFromOracle,
  explorerTx,
  parseEvents,
  requestTransferIx,
  toUnits,
  usd,
} from "./lib/syn-vault.ts";
import { loadKeypair } from "./lib/keys.ts";

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* optional */
}

const args = new Map(
  process.argv.slice(2).map((a) => {
    const s = a.replace(/^--/, "");
    const i = s.indexOf("=");
    return (i < 0 ? [s, "true"] : [s.slice(0, i), s.slice(i + 1)]) as [string, string];
  }),
);
const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const CLUSTER = RPC_URL.includes("devnet") ? "devnet" : /localhost|127\.0\.0\.1/.test(RPC_URL) ? "localnet" : "custom";
const ORACLE_URL = process.env.ORACLE_URL || `http://localhost:${process.env.ORACLE_PORT || 8787}`;

async function main() {
  const dep = JSON.parse(readFileSync(resolve(ROOT, `deployments/${CLUSTER}.json`), "utf8"));
  const conn = new Connection(RPC_URL, "confirmed");
  const agent = loadKeypair(resolve(ROOT, process.env.AGENT_KEYPAIR || "keys/agent-keypair.json"));
  const vault = new PublicKey(dep.vault);
  const vs = decodeVault((await conn.getAccountInfo(vault))!.data);

  const to = args.get("to") ?? "0";
  const dest = new PublicKey(to === "attacker" ? dep.attacker.address : dep.payees[Number(to)].address);
  const kind = args.get("kind") === "buy" ? KIND.BUY : KIND.PAY;
  // PAY is priced as the vault's (USDC) mint; BUY attests the asset being bought.
  const asset = kind === KIND.BUY ? (args.get("asset") ?? "SOL") : dep.mint;
  const amount = toUnits(args.get("amount") ?? "1", vs.mint_decimals);

  const res = await fetch(`${ORACLE_URL}/attest?mint=${encodeURIComponent(asset)}`);
  if (!res.ok) throw new Error(`oracle ${res.status}: ${await res.text()}`);
  const att = (await res.json()) as { ed25519_ix: { program_id: string; data_b64: string }; source: { endpoints: string[] }; simulated: unknown };

  const tx = new Transaction().add(
    ed25519IxFromOracle(att.ed25519_ix),
    requestTransferIx({ agent: agent.publicKey, vault, vaultState: vs, dest, amount, kind }),
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [agent], { commitment: "confirmed" });
  const meta = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const [d] = parseEvents(meta?.meta?.logMessages ?? []).decisions;
  if (!d) throw new Error("no Decision event in logs");

  console.log(`${d.verdict} (${d.reason}) · request #${d.request_id} · ${usd(d.usd_value)} → ${d.dest.toBase58()}`);
  console.log(`  price ${usd(d.price)} · usdc ${Number(d.usdc_price) / 1e6} · 24h ${Number(d.change_24h_bps) / 100}%`);
  console.log(`  CoinGecko endpoints: ${att.source.endpoints.join(" | ")}${att.simulated ? "  [SIMULATED for demo]" : ""}`);
  if (d.pending) console.log(`  pending ${d.pending.toBase58()}`);
  console.log(`  ${explorerTx(sig, RPC_URL)}`);
}

main().catch((e) => {
  console.error(`✗ ${(e as Error).message}`);
  process.exit(1);
});
