// API for the dashboard (local dev). Reads the vault straight from the chain
// and the agent's decision memos from agent/runs/feed.jsonl.
//
//   GET  /api/vault    vault summary, pending timelocks, program/explorer links
//   GET  /api/feed     agent runs (newest first): memo, actions, verdicts, tx links
//   GET  /api/job      the scenario run in progress (or the last one) + live log
//   POST /api/run      {scenario} → runs scripts/run-scenarios.ts --only=<id>
//   POST /api/cancel   {request_id} → owner cancels a pending (WAIT) transfer
//   POST /api/freeze   {frozen} → owner freezes / unfreezes the vault
//   POST /api/pay      {dest, amount_usd, memo} → manual payment request (agent key)
//   POST /api/allowlist {op:"add", address, name, team} | {op:"remove", address}
//                      → set_allowlist signed by the owner key
//
// The POST routes sign with the local owner key and exist on localnet only.
// No secrets are read into responses: the scenario runner loads .env itself.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { resolve } from "node:path";
import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ROOT, decodePending, explorerAddress, explorerTx, setAllowlistIx, setFrozenIx } from "../scripts/lib/syn-vault.ts";
import { VaultClient } from "../agent/src/vault.ts";

const PORT = Number(process.env.APP_API_PORT ?? 8790);
const DEVNET = process.env.CLUSTER === "devnet";
const RPC_URL = DEVNET ? process.env.RPC_URL || "https://api.devnet.solana.com" : process.env.LOCAL_RPC_URL || "http://127.0.0.1:8899";
const FEED = resolve(ROOT, "agent/runs/feed.jsonl");
const PENDING_SIZE = 8 + 32 + 8 + 32 + 32 + 32 + 8 + 8 + 8 + 8 + 1;
const SCENARIOS = ["normal", "injection", "crash", "depeg", "big-invoice"];

const ORACLE_URL = process.env.ORACLE_URL || "http://127.0.0.1:8787";
const DEPLOYMENT = resolve(ROOT, `deployments/${DEVNET ? "devnet" : "localnet"}.json`);
const vault = new VaultClient({ rpcUrl: RPC_URL, oracleUrl: ORACLE_URL, cluster: DEVNET ? "devnet" : "localnet" });
const MAX_ALLOWLIST = 16;

async function vaultView() {
  const summary = await vault.summary();
  const pend = await vault.conn.getProgramAccounts(new PublicKey(vault.dep.program_id), {
    filters: [{ dataSize: PENDING_SIZE }, { memcmp: { offset: 8, bytes: vault.vault.toBase58() } }],
  });
  const names = new Map(vault.dep.payees.map((p) => [p.address, p.name]));
  const pending = pend
    .map(({ pubkey, account }) => {
      const p = decodePending(account.data);
      return {
        address: pubkey.toBase58(),
        request_id: Number(p.request_id),
        dest: p.dest.toBase58(),
        dest_name: names.get(p.dest.toBase58()) ?? null,
        amount_usdc: Number(p.amount) / 10 ** vault.dep.mint_decimals,
        usd: Number(p.usd) / 1e6,
        unlock_at: Number(p.unlock_at),
      };
    })
    .sort((a, b) => a.request_id - b.request_id);
  return {
    ...summary,
    cluster: vault.dep.cluster,
    program_id: vault.dep.program_id,
    mint: vault.dep.mint,
    agent: vault.agent.publicKey.toBase58(),
    allowlist: summary.allowlist.map((a) => ({ ...a, team: vault.dep.payees.find((p) => p.address === a.address)?.team ?? null })),
    attacker: vault.dep.attacker.address,
    owner_actions: !DEVNET,
    pending,
    links: {
      vault: explorerAddress(vault.vault, RPC_URL),
      program: explorerAddress(vault.dep.program_id, RPC_URL),
    },
  };
}

// Symbols for bought tokens. Older runs stored the mint when the oracle had no
// symbol yet; resolve it from later runs or from the oracle's CoinGecko index.
const symbols = new Map<string, string>();
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function symbolFor(mint: string): Promise<string | null> {
  if (symbols.has(mint)) return symbols.get(mint)!;
  try {
    const r = (await (await fetch(`${ORACLE_URL}/attest?mint=${encodeURIComponent(mint)}`)).json()) as { display?: { symbol?: string | null } };
    if (r.display?.symbol) symbols.set(mint, r.display.symbol);
  } catch {
    /* oracle down: keep the mint */
  }
  return symbols.get(mint) ?? null;
}

interface FeedAction {
  action: string;
  request: Record<string, string>;
  coingecko?: { asset: string | null };
}

async function feedView() {
  if (!existsSync(FEED)) return { runs: [] };
  const runs = readFileSync(FEED, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { actions: FeedAction[]; cluster?: string })
    // Only runs from the cluster this API reads, so every Explorer link matches it.
    .filter((r) => (r.cluster ?? "localnet") === vault.dep.cluster)
    .reverse();
  const buys = runs.flatMap((r) => r.actions).filter((a) => a.action === "buy" && a.coingecko);
  for (const a of buys) if (a.request.asset && a.coingecko!.asset && !MINT_RE.test(a.coingecko!.asset)) symbols.set(a.request.asset, a.coingecko!.asset);
  for (const a of buys) {
    const mint = a.request.asset;
    if (mint && (!a.coingecko!.asset || MINT_RE.test(a.coingecko!.asset))) a.coingecko!.asset = (await symbolFor(mint)) ?? a.coingecko!.asset;
  }
  return { runs };
}

// ── Scenario jobs (one at a time) ───────────────────────────────────────────
interface Job {
  id: number;
  scenario: string;
  status: "running" | "done" | "error";
  started_at: number;
  ended_at: number | null;
  log: string[];
  error: string | null;
}
let job: Job | null = null;
let jobSeq = 0;

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

function startJob(scenario: string): Job {
  const j: Job = { id: ++jobSeq, scenario, status: "running", started_at: Date.now(), ended_at: null, log: [], error: null };
  job = j;
  const child = spawn(process.execPath, [resolve(ROOT, "scripts/run-scenarios.ts"), `--only=${scenario}`, "--keep-waits"], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const push = (chunk: Buffer) => {
    for (const line of strip(chunk.toString()).split("\n")) {
      const t = line.trimEnd();
      if (!t || t.startsWith("[oracle:")) continue;
      j.log.push(t.slice(0, 300));
    }
    if (j.log.length > 200) j.log.splice(0, j.log.length - 200);
  };
  child.stdout.on("data", push);
  child.stderr.on("data", push);
  child.on("close", (code) => {
    j.ended_at = Date.now();
    j.status = code === 0 ? "done" : "error";
    if (code !== 0) j.error = [...j.log].reverse().find((l) => l.startsWith("✗"))?.slice(2) ?? `runner exited with code ${code}`;
  });
  return j;
}

// ── Owner actions (localnet only) ──────────────────────────────────────────
function appendOwnerRecord(title: string, action: Record<string, unknown>, scenario = "owner", model = "owner (app)") {
  const rec = {
    scenario,
    title,
    expected: "",
    simulated: null,
    cluster: vault.dep.cluster,
    at: new Date().toISOString(),
    model,
    task: title,
    documents: [],
    memo: "",
    actions: [action],
    coingecko_endpoints: [],
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  appendFileSync(FEED, JSON.stringify(rec) + "\n");
}

async function setFrozen(frozen: boolean) {
  const owner = VaultClient.ownerKeypair();
  const sig = await sendAndConfirmTransaction(vault.conn, new Transaction().add(setFrozenIx(owner.publicKey, frozen)), [owner], {
    commitment: "confirmed",
  });
  return { frozen, tx: sig, explorer: explorerTx(sig, RPC_URL) };
}

// ── Manual payment (Pay screen) ────────────────────────────────────────────
async function manualPay(b: Record<string, unknown>) {
  const dest = new PublicKey(String(b.dest ?? ""));
  const usdIn = Number(b.amount_usd);
  if (!(usdIn > 0) || usdIn > 1e9) throw new Error("amount_usd must be a positive number");
  const memo = String(b.memo ?? "").slice(0, 120);
  // USD → USDC at the live CoinGecko price, so the program values it at ≈ the typed USD.
  const att = await vault.attest(vault.dep.mint);
  const usdc = Math.round((usdIn / att.display.usdc_usd) * 1e6) / 1e6;
  const name = vault.dep.payees.find((p) => p.address === dest.toBase58())?.name ?? null;
  const rec = await vault.request({
    actor: "manual",
    kind: "pay",
    dest,
    amountUsdc: usdc.toFixed(6),
    asset: vault.dep.mint,
    request: { payee: name ?? dest.toBase58(), dest: dest.toBase58(), amount_usdc: usdc.toFixed(2), amount_usd: usdIn.toFixed(2), memo },
  });
  if (!rec.error) appendOwnerRecord(`Manual payment from the Pay screen`, rec as unknown as Record<string, unknown>, "manual", "manual (app)");
  return rec;
}

// ── Allowlist (owner) ──────────────────────────────────────────────────────
async function changeAllowlist(b: Record<string, unknown>) {
  const owner = VaultClient.ownerKeypair();
  const state = await vault.state();
  const list = state.allowlist.map((k) => k.toBase58());
  const address = new PublicKey(String(b.address ?? "").trim()).toBase58();
  const tx = new Transaction();
  let title: string;
  if (b.op === "add") {
    const name = String(b.name ?? "").trim().slice(0, 40);
    const team = String(b.team ?? "").trim().slice(0, 60);
    if (!name) throw new Error("name is required");
    if (list.includes(address)) throw new Error("already on the allowlist");
    if (list.length >= MAX_ALLOWLIST) throw new Error(`the allowlist holds at most ${MAX_ALLOWLIST} addresses`);
    if (address === vault.agent.publicKey.toBase58()) throw new Error("the agent key can't be a payee");
    const pk = new PublicKey(address);
    const ata = getAssociatedTokenAddressSync(state.mint, pk, true);
    // The payee needs a USDC token account to receive; the owner pays its rent.
    tx.add(createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, ata, pk, state.mint));
    tx.add(setAllowlistIx(owner.publicKey, [...list, address].map((k) => new PublicKey(k))));
    const payees = vault.dep.payees.filter((p) => p.address !== address);
    payees.push({ name, team: team || undefined, address, token_account: ata.toBase58() });
    vault.dep.payees = payees;
    title = `Owner added ${name} to the allowlist`;
  } else if (b.op === "remove") {
    if (!list.includes(address)) throw new Error("not on the allowlist");
    tx.add(setAllowlistIx(owner.publicKey, list.filter((k) => k !== address).map((k) => new PublicKey(k))));
    title = `Owner removed ${vault.dep.payees.find((p) => p.address === address)?.name ?? address} from the allowlist`;
  } else throw new Error("op must be add or remove");
  const sig = await sendAndConfirmTransaction(vault.conn, tx, [owner], { commitment: "confirmed" });
  // Names stay in the deployment file (also for removed payees) so past decisions keep their labels.
  const dep = JSON.parse(readFileSync(DEPLOYMENT, "utf8"));
  dep.payees = vault.dep.payees;
  writeFileSync(DEPLOYMENT, JSON.stringify(dep, null, 2) + "\n");
  return { op: b.op, address, title, tx: sig, explorer: explorerTx(sig, RPC_URL) };
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let s = "";
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status: number, payload: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(payload));
  };
  try {
    if (req.method === "GET") {
      if (url.pathname === "/api/vault") return send(200, await vaultView());
      if (url.pathname === "/api/feed") return send(200, await feedView());
      if (url.pathname === "/api/job") return send(200, { job });
      return send(404, { error: "not found" });
    }
    if (req.method !== "POST") return send(405, { error: "method not allowed" });
    if (DEVNET) return send(403, { error: "owner actions and scenario runs are local-only; on devnet the owner signs with a wallet" });
    const b = await body(req);

    if (url.pathname === "/api/run") {
      const scenario = String(b.scenario ?? "");
      if (!SCENARIOS.includes(scenario)) return send(400, { error: `unknown scenario ${scenario}` });
      if (job?.status === "running") return send(409, { error: `the agent is still running “${job.scenario}”`, job });
      return send(202, { job: startJob(scenario) });
    }
    if (url.pathname === "/api/cancel") {
      const id = Number(b.request_id);
      if (!Number.isInteger(id)) return send(400, { error: "request_id required" });
      const rec = await vault.ownerCancel(VaultClient.ownerKeypair(), id);
      if (rec.error) return send(502, { error: rec.error });
      appendOwnerRecord(`Owner cancelled timelocked transfer #${id}`, rec as unknown as Record<string, unknown>);
      return send(200, rec);
    }
    if (url.pathname === "/api/pay") {
      if (job?.status === "running") return send(409, { error: "the agent is running; try again when it finishes" });
      const rec = await manualPay(b);
      if (rec.error) return send(502, { error: rec.error });
      return send(200, rec);
    }
    if (url.pathname === "/api/allowlist") {
      if (job?.status === "running") return send(409, { error: "wait for the agent run to finish" });
      return send(200, await changeAllowlist(b));
    }
    if (url.pathname === "/api/freeze") {
      if (job?.status === "running") return send(409, { error: "wait for the agent run to finish" });
      return send(200, await setFrozen(Boolean(b.frozen)));
    }
    return send(404, { error: "not found" });
  } catch (e) {
    return send(502, { error: (e as Error).message.split("\n")[0] });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`syn app api on http://localhost:${PORT} (${DEVNET ? "devnet" : "localnet"} · ${RPC_URL})`));
