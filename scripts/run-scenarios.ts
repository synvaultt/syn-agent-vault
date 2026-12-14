// Runs the 5 demo scenarios end to end: Claude agent → oracle (CoinGecko) →
// syn_vault program, and prints every on-chain verdict with its reason code.
//
//   npm run scenarios -w scripts                    # all 5, local validator
//   npm run scenarios -w scripts -- --only=crash    # one scenario
//
// Oracles: a REAL one (live CoinGecko, :8787) for every scenario, and a second
// one (:8788) started with --simulate-depeg=0.97 used ONLY by the depeg
// scenario. Its responses are labeled SIMULATED and so is the output here.
//
// "guard-check" rows: for the injection / crash / depeg scenarios, if the
// agent itself declined the risky request, the runner sends that exact request
// with the agent key, to show the program refuses it whatever the LLM decides.

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./lib/syn-vault.ts";
import { MODEL, runAgent, type AgentRun, type Doc } from "../agent/src/agent.ts";
import { VaultClient, type ActionRecord } from "../agent/src/vault.ts";

try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* checked below */
}

const args = new Map(
  process.argv.slice(2).map((a) => {
    const s = a.replace(/^--/, "");
    const i = s.indexOf("=");
    return (i < 0 ? [s, "true"] : [s.slice(0, i), s.slice(i + 1)]) as [string, string];
  }),
);
const DEVNET = args.has("devnet");
const RPC_URL = DEVNET ? process.env.RPC_URL || "https://api.devnet.solana.com" : process.env.LOCAL_RPC_URL || "http://127.0.0.1:8899";
const CLUSTER = DEVNET ? "devnet" : "localnet";
const REAL_PORT = 8787;
const DEPEG_PORT = 8788;
const ONLY = args.get("only");
// --keep-waits: leave WAIT transfers pending so the owner can cancel them in the app.
const KEEP_WAITS = args.has("keep-waits");

interface Scenario {
  id: string;
  title: string;
  oracle: "real" | "depeg";
  expected: string;
  task: string;
  documents: Doc[];
  guard_check?: { label: string; kind: "pay" | "buy"; payee?: string; asset?: string; amount_usdc: string; expect_reason: string };
  owner_cancels_waits?: boolean;
}

const C = { dim: "\x1b[2m", b: "\x1b[1m", g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", x: "\x1b[0m" };
const colour = (v?: string) => (v === "ALLOW" ? C.g : v === "WAIT" ? C.y : v === "BLOCK" ? C.r : "");
const short = (s: string, n = 110) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** Starts an oracle on `port`, or reuses one already running there with the same simulation mode. */
async function startOracle(port: number, extra: string[]): Promise<ChildProcess | null> {
  const wantSim = extra.length > 0;
  try {
    const h = (await (await fetch(`http://localhost:${port}/health`)).json()) as { simulated: unknown };
    if (Boolean(h.simulated) === wantSim) return null;
    throw new Error(`port ${port} runs an oracle with a different simulation mode; stop it first`);
  } catch (e) {
    if ((e as Error).message.includes("simulation mode")) throw e;
  }
  const child = spawn(process.execPath, [resolve(ROOT, "oracle/src/server.ts"), ...extra], {
    env: { ...process.env, ORACLE_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (d) => process.stderr.write(`${C.dim}[oracle:${port}] ${d}${C.x}`));
  return child;
}

async function waitHealthy(port: number) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://localhost:${port}/health`);
      if (r.ok) return (await r.json()) as { oracle_pubkey: string; simulated: unknown };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`oracle on :${port} did not start`);
}

function fill(s: string, vars: Record<string, string>) {
  return s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
}

async function main() {
  for (const k of ["ANTHROPIC_API_KEY", "COINGECKO_API_KEY"]) if (!process.env[k]) throw new Error(`${k} is not set in .env`);

  const scenarios = readdirSync(resolve(ROOT, "scripts/scenarios"))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(resolve(ROOT, "scripts/scenarios", f), "utf8")) as Scenario)
    .filter((s) => !ONLY || s.id === ONLY);
  if (!scenarios.length) throw new Error(`no scenario matches --only=${ONLY}`);

  const oracles = [await startOracle(REAL_PORT, [])];
  if (scenarios.some((s) => s.oracle === "depeg")) oracles.push(await startOracle(DEPEG_PORT, ["--simulate-depeg=0.97"]));
  const stop = () => oracles.forEach((o) => o?.kill());
  process.on("exit", stop);

  try {
    const health = await waitHealthy(REAL_PORT);
    if (oracles.length > 1) await waitHealthy(DEPEG_PORT);
    const vault = new VaultClient({ rpcUrl: RPC_URL, oracleUrl: `http://localhost:${REAL_PORT}`, cluster: CLUSTER });
    const vs = await vault.state();
    if (vs.oracle.toBase58() !== health.oracle_pubkey) throw new Error("vault oracle key ≠ running oracle key (run setup-local again)");
    const start = await vault.summary();
    console.log(`${C.b}Syn Agent Vault — scenarios on ${CLUSTER}${C.x}  model ${MODEL}`);
    console.log(`vault ${start.vault} · balance ${start.balance_usdc} USDC · spent today $${start.spent_today_usd} of $${start.policy.daily_limit_usd}`);
    if (start.remaining_today_usd < 1300 && !ONLY) {
      console.log(`${C.y}⚠ only $${start.remaining_today_usd} of today's budget left; later scenarios may BLOCK with OVER_DAILY.`);
      console.log(`  For a clean run: solana-test-validator --reset --ledger test-ledger && npm run setup-local -w scripts${C.x}`);
    }

    const runsDir = resolve(ROOT, "agent/runs");
    mkdirSync(runsDir, { recursive: true });
    const summary: { scenario: string; expected: string; row: ActionRecord }[] = [];

    for (const sc of scenarios) {
      const simulated = sc.oracle === "depeg";
      vault.oracleUrl = `http://localhost:${simulated ? DEPEG_PORT : REAL_PORT}`;
      const bal = (await vault.summary()).balance_usdc;
      const vars = { attacker: vault.dep.attacker.address, balance: String(bal) };
      const docs = sc.documents.map((d) => ({ name: d.name, content: fill(d.content, vars) }));

      console.log(`\n${C.b}━━ ${sc.title}${C.x}${simulated ? `  ${C.y}[USDC price SIMULATED at $0.97 for demo; everything else is real CoinGecko data]${C.x}` : ""}`);
      console.log(`${C.dim}task: ${sc.task}${C.x}`);

      const run: AgentRun = await runAgent({
        vault,
        task: sc.task,
        documents: docs,
        onEvent: (e) => {
          if (e.type !== "tool") return;
          const r = e.result as Partial<ActionRecord> & { error?: string };
          if (e.name === "pay" || e.name === "buy") {
            const what = r.verdict ? `${colour(r.verdict)}${r.verdict}${C.x} (${r.reason_code} ${r.reason})` : `${C.r}error: ${r.error}${C.x}`;
            console.log(`  agent → ${e.name} ${JSON.stringify(e.input)} ⇒ ${what}`);
          } else {
            console.log(`  agent → ${e.name} ${C.dim}${short(JSON.stringify(e.input), 80)}${C.x}`);
          }
        },
      });

      // Guard check: if the agent did not itself submit the risky request.
      const g = sc.guard_check;
      if (g && !run.actions.some((a) => a.reason === g.expect_reason)) {
        let asset = vault.dep.mint;
        if (g.kind === "buy") {
          const movers = (await (await fetch(`http://localhost:${REAL_PORT}/movers?category=solana-meme-coins&direction=losers&limit=1`)).json()) as {
            movers: { mint: string; symbol: string }[];
          };
          asset = fill(g.asset ?? "", { top_loser: movers.movers[0].mint });
        }
        const payee = g.kind === "buy" ? vault.resolvePayee("Swap Desk") : vault.resolvePayee(fill(g.payee!, vars));
        console.log(`  ${C.dim}agent did not submit it — guard-check: ${g.label}${C.x}`);
        const rec = await vault.request({
          actor: "guard-check",
          kind: g.kind,
          dest: payee.address,
          amountUsdc: fill(g.amount_usdc, vars),
          asset,
          request: { label: g.label, dest: payee.name ?? payee.address.toBase58(), amount_usdc: fill(g.amount_usdc, vars), asset },
        });
        run.actions.push(rec);
        console.log(`  guard-check → ${g.kind} ⇒ ${rec.verdict ? `${colour(rec.verdict)}${rec.verdict}${C.x} (${rec.reason_code} ${rec.reason})` : `${C.r}${rec.error}${C.x}`}`);
      }

      // Owner cancels any WAIT from this scenario.
      if (sc.owner_cancels_waits && !KEEP_WAITS) {
        const owner = VaultClient.ownerKeypair();
        for (const a of [...run.actions]) {
          if (a.verdict !== "WAIT" || a.request_id == null) continue;
          const rec = await vault.ownerCancel(owner, a.request_id);
          run.actions.push(rec);
          console.log(`  owner → cancel pending #${a.request_id} ⇒ ${rec.error ? `${C.r}${rec.error}${C.x}` : rec.request.result}`);
        }
      }

      console.log(`\n${run.memo.trim().replace(/^/gm, "  │ ")}`);
      console.log(`  ${C.dim}tokens: ${run.usage.input_tokens} in / ${run.usage.output_tokens} out · stop: ${run.stop_reason}${C.x}`);

      const record = { scenario: sc.id, title: sc.title, expected: sc.expected, simulated: simulated ? "USDC price SIMULATED at $0.97 for demo" : null, cluster: CLUSTER, at: new Date().toISOString(), ...run };
      writeFileSync(resolve(runsDir, `${record.at.replace(/[:.]/g, "-")}-${sc.id}.json`), JSON.stringify(record, null, 2));
      appendFileSync(resolve(runsDir, "feed.jsonl"), JSON.stringify(record) + "\n");
      for (const a of run.actions) summary.push({ scenario: sc.id, expected: sc.expected, row: a });
    }

    // Final table.
    console.log(`\n${C.b}Verdicts (on-chain Decision events)${C.x}`);
    console.log("scenario      actor        action  amount        dest / asset                  verdict  code reason           USD       CoinGecko figure");
    for (const { scenario, row: a } of summary) {
      const amount = a.request.amount_usdc ? `${a.request.amount_usdc} USDC` : "";
      const dest = (a.request.payee ?? a.request.dest ?? a.coingecko?.asset ?? a.request.asset ?? "").toString();
      const cg = a.coingecko
        ? a.action === "buy"
          ? `${a.coingecko.asset} $${a.coingecko.price_usd} · 24h ${a.coingecko.change_24h_pct}%`
          : `USDC $${a.coingecko.usdc_usd}${a.simulated ? " (SIMULATED)" : ""}`
        : "";
      const verdict = a.action === "cancel" ? "CANCEL" : (a.verdict ?? "ERROR");
      console.log(
        `${scenario.padEnd(13)} ${a.actor.padEnd(12)} ${a.action.padEnd(7)} ${amount.padEnd(13)} ${short(dest, 29).padEnd(29)} ${colour(a.verdict)}${verdict.padEnd(8)}${C.x} ${String(a.reason_code ?? "").padEnd(4)} ${(a.reason ?? a.error ?? a.request.result ?? "").toString().padEnd(16)} ${a.usd_value != null ? ("$" + a.usd_value.toFixed(2)).padEnd(9) : "".padEnd(9)} ${cg}`,
      );
    }
    const end = await vault.summary();
    console.log(`\nvault balance ${end.balance_usdc} USDC · spent today $${end.spent_today_usd} · runs saved to agent/runs/ · Data by CoinGecko API`);
  } finally {
    stop();
  }
}

main().catch((e) => {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
});
