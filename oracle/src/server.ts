// Syn oracle HTTP service.
//
//   GET /health            oracle pubkey, CoinGecko plan, simulation state
//   GET /attest?mint=...   signed attestation (mint, devnet alias, or symbol)
//   GET /market[?mints=a,b] unsigned market snapshot (watched tokens + USDC peg)
//   GET /movers[?category=solana-meme-coins&direction=losers&limit=5] real top movers
//   GET /feed              Server-Sent Events: market snapshot every 10s
//
// Demo flag (clearly labeled "simulated" in every response). It is the only
// override: every asset price and 24h change always comes from CoinGecko.
//   --simulate-depeg=0.97          override the USDC price (depeg scenario)

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { CoinGecko, type Plan } from "./coingecko.ts";
import { loadKey } from "./keys.ts";
import { loadTokenConfig, Oracle, type Simulation } from "./oracle.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FEED_INTERVAL_MS = 10_000;

export function parseSimulation(argv: string[]): Simulation {
  const sim: Simulation = {};
  for (const arg of argv) {
    const [flag, value] = arg.split("=", 2);
    if (flag === "--simulate-depeg") {
      const p = Number(value);
      if (!(p > 0 && p < 2)) throw new Error(`--simulate-depeg expects a USD price like 0.97, got ${value}`);
      sim.usdcPrice = p;
    } else if (flag.startsWith("--simulate")) {
      throw new Error(`unknown flag ${flag}: only --simulate-depeg exists (asset data is never simulated)`);
    }
  }
  return sim;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body, null, 2));
}

export function makeHandler(oracle: Oracle) {
  const sseClients = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;

  async function broadcast() {
    let payload: string;
    try {
      payload = `event: market\ndata: ${JSON.stringify(await oracle.market())}\n\n`;
    } catch (e) {
      payload = `event: error\ndata: ${JSON.stringify({ error: (e as Error).message })}\n\n`;
    }
    for (const c of sseClients) c.write(payload);
  }

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "GET, OPTIONS");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });

    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      switch (url.pathname) {
        case "/health":
          return send(res, 200, {
            ok: true,
            oracle_pubkey: oracle.key.address,
            coingecko_plan: oracle.cg.resolvedPlan ?? "not yet detected",
            simulated: oracle.simulationLabel(),
          });
        case "/attest": {
          const mint = url.searchParams.get("mint");
          if (!mint) return send(res, 400, { error: "missing ?mint=" });
          return send(res, 200, await oracle.attest(mint));
        }
        case "/market": {
          const mints = url.searchParams.get("mints")?.split(",").filter(Boolean);
          return send(res, 200, await oracle.market(mints));
        }
        case "/movers": {
          const dir = url.searchParams.get("direction");
          return send(
            res,
            200,
            await oracle.movers({
              category: url.searchParams.get("category") ?? undefined,
              direction: dir === "gainers" ? "gainers" : "losers",
              limit: Number(url.searchParams.get("limit") ?? 5),
            }),
          );
        }
        case "/feed": {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          sseClients.add(res);
          req.on("close", () => {
            sseClients.delete(res);
            if (sseClients.size === 0 && timer) timer = void clearInterval(timer);
          });
          if (!timer) timer = setInterval(broadcast, FEED_INTERVAL_MS);
          await broadcast();
          return;
        }
        default:
          return send(res, 404, { error: "not found", routes: ["/health", "/attest?mint=", "/market", "/movers", "/feed"] });
      }
    } catch (e) {
      const err = e as Error & { status?: number };
      const status = err.message.startsWith("invalid base58") || err.message.startsWith("mint must") ? 400 : 502;
      return send(res, status, { error: err.message });
    }
  };
  return { handler, close: () => timer && clearInterval(timer) };
}

async function main() {
  const envPath = resolve(ROOT, ".env");
  if (existsSync(envPath)) process.loadEnvFile(envPath);

  const keyPath = resolve(ROOT, process.env.ORACLE_KEYPAIR ?? "keys/oracle-keypair.json");
  const key = loadKey(keyPath);
  const cg = new CoinGecko({
    apiKey: process.env.COINGECKO_API_KEY ?? "",
    plan: (process.env.COINGECKO_PLAN as Plan | undefined) || undefined,
  });
  const tokens = loadTokenConfig(resolve(ROOT, "oracle/tokens.json"));
  // Test mints created by scripts/setup-*.ts are priced as the mainnet mint
  // they stand in for (deployments/<cluster>.json → priced_as).
  const depDir = resolve(ROOT, "deployments");
  if (existsSync(depDir)) {
    for (const f of readdirSync(depDir).filter((f) => f.endsWith(".json"))) {
      const d = JSON.parse(readFileSync(resolve(depDir, f), "utf8")) as { mint?: string; priced_as?: string };
      if (d.mint && d.priced_as) tokens.aliases[d.mint] = d.priced_as;
    }
  }
  const oracle = new Oracle({ cg, key, tokens });
  oracle.simulation = parseSimulation(process.argv.slice(2));

  const plan = await cg.detectPlan();
  const port = Number(process.env.ORACLE_PORT ?? 8787);
  const { handler } = makeHandler(oracle);
  createServer(handler).listen(port, () => {
    console.log(`syn oracle listening on http://localhost:${port}`);
    console.log(`  oracle pubkey : ${key.address}`);
    console.log(`  coingecko     : ${plan} plan (key loaded from env, not shown)`);
    const sim = oracle.simulationLabel();
    if (sim) console.log(`  ⚠ SIMULATION  : ${JSON.stringify(sim)}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`oracle failed to start: ${(e as Error).message}`);
    process.exit(1);
  });
}
