// Run the agent on a free-form task against the vault.
//   npm start -w agent -- --task "pay the 3 approved vendors their weekly invoices" [--devnet]

import { resolve } from "node:path";
import { ROOT } from "../../scripts/lib/syn-vault.ts";
import { runAgent } from "./agent.ts";
import { VaultClient } from "./vault.ts";

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* optional */
}
const argv = process.argv.slice(2);
const task = argv[argv.indexOf("--task") + 1];
if (!argv.includes("--task") || !task) {
  console.error('usage: npm start -w agent -- --task "..." [--devnet]');
  process.exit(1);
}
const devnet = argv.includes("--devnet");
const vault = new VaultClient({
  rpcUrl: devnet ? process.env.RPC_URL || "https://api.devnet.solana.com" : process.env.LOCAL_RPC_URL || "http://127.0.0.1:8899",
  oracleUrl: process.env.ORACLE_URL || "http://localhost:8787",
  cluster: devnet ? "devnet" : "localnet",
});
const run = await runAgent({
  vault,
  task,
  onEvent: (e) => e.type === "tool" && console.log(`→ ${e.name} ${JSON.stringify(e.input)}`),
});
for (const a of run.actions) console.log(`${a.action} ⇒ ${a.verdict ?? "ERROR"} (${a.reason_code ?? ""} ${a.reason ?? a.error ?? ""}) ${a.explorer ?? ""}`);
console.log(`\n${run.memo}`);
