import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import nacl from "tweetnacl";
import bs58 from "bs58";
import {
  decodeAttestation,
  ed25519InstructionData,
  encodeAttestation,
  pctToBps,
  toE6,
  verify,
} from "../src/attestation.ts";
import { CoinGecko, DEMO_BASE, PRO_BASE } from "../src/coingecko.ts";
import { Oracle, type TokenConfig } from "../src/oracle.ts";
import { makeHandler, parseSimulation } from "../src/server.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const DEVNET_TEST_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const API_KEY = "CG-test-key-should-never-leak";

const tokens: TokenConfig = {
  usdc: USDC,
  tokens: [
    { symbol: "USDC", mint: USDC },
    { symbol: "SOL", mint: SOL },
  ],
  aliases: { [DEVNET_TEST_MINT]: USDC },
};

function key() {
  const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
  return { publicKey: kp.publicKey, secretKey: kp.secretKey, address: bs58.encode(kp.publicKey) };
}

/** Fake CoinGecko: records calls; `plan` decides which base accepts the key. */
function fakeFetch(opts: { plan?: "pro" | "demo"; solChange?: number | null; usdc?: number } = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const plan = opts.plan ?? "pro";
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    const isPro = url.startsWith(PRO_BASE);
    const authorized = plan === "pro" ? isPro && headers["x-cg-pro-api-key"] === API_KEY : !isPro && headers["x-cg-demo-api-key"] === API_KEY;
    if (!authorized) return new Response(JSON.stringify({ error: "invalid key" }), { status: 401 });
    const path = url.replace(PRO_BASE, "").replace(DEMO_BASE, "");
    if (path === "/ping") return Response.json({ gecko_says: "(V3) To the Moon!" });
    if (path.startsWith("/simple/price")) {
      const ids = new URL("http://x" + path).searchParams.get("ids")!.split(",");
      const body: Record<string, unknown> = {};
      if (ids.includes("usd-coin")) body["usd-coin"] = { usd: opts.usdc ?? 0.9998, usd_24h_change: -0.01 };
      // Native SOL: market cap of the whole supply, unlike the wSOL contract.
      if (ids.includes("solana")) body.solana = { usd: 142.41, usd_24h_change: -4.5, usd_24h_vol: 4.2e9, usd_market_cap: 7.9e10, last_updated_at: 1765281595 };
      return Response.json(body);
    }
    if (path.startsWith("/simple/token_price/solana")) {
      const addrs = new URL("http://x" + path).searchParams.get("contract_addresses")!.split(",");
      const body: Record<string, unknown> = {};
      for (const a of addrs) {
        // Real CoinGecko lowercases contract keys.
        if (a === SOL) body[a.toLowerCase()] = { usd: 142.37, usd_24h_change: opts.solChange === undefined ? -4.567 : opts.solChange, usd_24h_vol: 3.1e9, usd_market_cap: 7.6e10, last_updated_at: 1765281590 };
        if (a === USDC) body[a.toLowerCase()] = { usd: 0.9998, usd_24h_change: -0.01, usd_24h_vol: 5e9, usd_market_cap: 7e10, last_updated_at: 1765281590 };
      }
      return Response.json(body);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}

function makeOracle(opts: Parameters<typeof fakeFetch>[0] & { now?: () => number } = {}) {
  const f = fakeFetch(opts);
  let ms = 1_765_281_600_000;
  const clock = { advance: (d: number) => (ms += d) };
  const cg = new CoinGecko({ apiKey: API_KEY, fetchFn: f.fn, now: () => ms });
  const oracle = new Oracle({ cg, key: key(), tokens, nowSecs: () => Math.floor(ms / 1000) });
  return { oracle, calls: f.calls, clock };
}

// --- byte layout -----------------------------------------------------------

test("attestation encodes to the exact 64-byte layout the program parses", () => {
  const msg = encodeAttestation({
    mint: SOL,
    price_usd_e6: 142_370_000n,
    usdc_price_e6: 999_800n,
    change_24h_bps: -457n,
    ts: 1_765_281_600n,
  });
  assert.equal(msg.length, 64);
  assert.deepEqual(msg.slice(0, 32), bs58.decode(SOL));
  const v = new DataView(msg.buffer);
  assert.equal(v.getBigUint64(32, true), 142_370_000n);
  assert.equal(v.getBigUint64(40, true), 999_800n);
  assert.equal(v.getBigInt64(48, true), -457n);
  assert.equal(v.getBigInt64(56, true), 1_765_281_600n);
  assert.deepEqual(decodeAttestation(msg), {
    mint: SOL,
    price_usd_e6: 142_370_000n,
    usdc_price_e6: 999_800n,
    change_24h_bps: -457n,
    ts: 1_765_281_600n,
  });
});

test("ed25519 instruction data embeds pubkey/sig/msg with u16::MAX indices", () => {
  const k = key();
  const msg = new Uint8Array(64).fill(9);
  const sig = nacl.sign.detached(msg, k.secretKey);
  const d = ed25519InstructionData(k.publicKey, sig, msg);
  const v = new DataView(d.buffer);
  assert.equal(d[0], 1);
  const [sigOff, sigIx, pkOff, pkIx, msgOff, msgLen, msgIx] = [2, 4, 6, 8, 10, 12, 14].map((o) => v.getUint16(o, true));
  assert.deepEqual([sigIx, pkIx, msgIx], [0xffff, 0xffff, 0xffff]);
  assert.equal(msgLen, 64);
  assert.deepEqual(d.slice(pkOff, pkOff + 32), k.publicKey);
  assert.deepEqual(d.slice(sigOff, sigOff + 64), sig);
  assert.deepEqual(d.slice(msgOff, msgOff + 64), msg);
});

test("unit conversions", () => {
  assert.equal(toE6(0.9998), 999_800n);
  assert.equal(toE6(142.37), 142_370_000n);
  assert.equal(pctToBps(-30), -3000n);
  assert.equal(pctToBps(-4.567), -457n);
  assert.throws(() => pctToBps(null), /missing 24h change/);
  assert.throws(() => toE6(-1));
});

// --- oracle ----------------------------------------------------------------

test("attest signs real CoinGecko figures and cites the endpoints", async () => {
  const { oracle } = makeOracle();
  const r = await oracle.attest("SOL");
  assert.deepEqual(r.attestation, {
    mint: SOL,
    price_usd_e6: "142370000",
    usdc_price_e6: "999800",
    change_24h_bps: -457,
    ts: 1_765_281_600,
  });
  const msg = Buffer.from(r.message_b64, "base64");
  assert.ok(verify(msg, bs58.decode(r.signature_b58), bs58.decode(r.oracle_pubkey)));
  assert.deepEqual(decodeAttestation(msg).mint, SOL);
  assert.ok(r.source.endpoints.some((e) => e.startsWith("/simple/token_price/solana?")));
  assert.ok(r.source.endpoints.includes("/simple/price?ids=usd-coin&vs_currencies=usd&include_24hr_change=true"));
  assert.equal(r.simulated, null);
  assert.equal(r.attribution, "Data by CoinGecko API");
});

test("tampered message no longer verifies", async () => {
  const { oracle } = makeOracle();
  const r = await oracle.attest("SOL");
  const msg = Buffer.from(r.message_b64, "base64");
  msg[40] ^= 0xff;
  assert.equal(verify(msg, bs58.decode(r.signature_b58), bs58.decode(r.oracle_pubkey)), false);
});

test("API key goes only in the header, never in URLs or responses", async () => {
  const { oracle, calls } = makeOracle();
  const r = await oracle.attest("SOL");
  const m = await oracle.market();
  for (const c of calls) {
    assert.ok(!c.url.includes(API_KEY), "key in URL");
  }
  assert.ok(calls.some((c) => c.headers["x-cg-pro-api-key"] === API_KEY));
  assert.ok(!JSON.stringify(r).includes(API_KEY));
  assert.ok(!JSON.stringify(m).includes(API_KEY));
});

test("falls back to the Demo API when the key is a Demo key", async () => {
  const { oracle, calls } = makeOracle({ plan: "demo" });
  const r = await oracle.attest("SOL");
  assert.equal(r.source.plan, "demo");
  assert.ok(calls.at(-1)!.url.startsWith(DEMO_BASE));
  assert.equal(calls.at(-1)!.headers["x-cg-demo-api-key"], API_KEY);
});

test("caches CoinGecko responses for 10s", async () => {
  const { oracle, calls, clock } = makeOracle();
  await oracle.attest("SOL");
  const n = calls.length;
  clock.advance(9_000);
  const r2 = await oracle.attest("SOL");
  assert.equal(calls.length, n, "served from cache");
  assert.equal(r2.source.cached, true);
  clock.advance(1_001);
  await oracle.attest("SOL");
  assert.equal(calls.length, n + 2, "refetched token price + peg");
});

test("devnet test mint is priced via its mainnet alias", async () => {
  const { oracle } = makeOracle();
  const r = await oracle.attest(DEVNET_TEST_MINT);
  assert.equal(r.attestation.mint, USDC);
  assert.equal(r.priced_via_alias, true);
  assert.equal(r.requested_mint, DEVNET_TEST_MINT);
});

test("refuses to attest when CoinGecko has no 24h change", async () => {
  const { oracle } = makeOracle({ solChange: null });
  await assert.rejects(oracle.attest("SOL"), /missing 24h change/);
});

test("rejects unknown and malformed mints", async () => {
  const { oracle } = makeOracle();
  await assert.rejects(oracle.attest("not-a-mint"), /invalid base58/);
  await assert.rejects(oracle.attest(DEVNET_TEST_MINT.slice(0, 40)), /mint must be 32 bytes|invalid base58/);
  await assert.rejects(oracle.attest("11111111111111111111111111111111"), /no Solana price/);
});

test("simulation flags override data and are always labeled", async () => {
  const { oracle } = makeOracle();
  oracle.simulation = parseSimulation(["--simulate-depeg=0.97", "--simulate-change=SOL:-3000"], (s) => oracle.resolve(s));
  const r = await oracle.attest("SOL");
  assert.equal(r.attestation.usdc_price_e6, "970000");
  assert.equal(r.attestation.change_24h_bps, -3000);
  assert.equal(r.simulated?.active, true);
  assert.match(r.simulated!.note, /SIMULATED/);

  const usdc = await oracle.attest("USDC");
  assert.equal(usdc.attestation.price_usd_e6, "970000");

  const m = await oracle.market();
  assert.equal(m.usdc_peg.simulated, true);
  assert.equal(m.usdc_peg.price_usd, 0.97);
  assert.equal(m.usdc_peg.real_price_usd, 0.9998, "real figure kept alongside");
  assert.equal(m.tokens.find((t) => t.symbol === "SOL")!.simulated, true);
  assert.equal(m.tokens.find((t) => t.symbol === "SOL")!.change_24h_pct, -30);

  assert.throws(() => parseSimulation(["--simulate-depeg=abc"], (s) => oracle.resolve(s)));
  assert.throws(() => parseSimulation(["--simulate-change=SOL"], (s) => oracle.resolve(s)));
});

// --- HTTP ------------------------------------------------------------------

test("HTTP routes", async (t) => {
  const { oracle } = makeOracle();
  const { handler, close } = makeHandler(oracle);
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => {
    close();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.oracle_pubkey, key().address);

  const att = await fetch(`${base}/attest?mint=SOL`);
  assert.equal(att.status, 200);
  assert.equal(att.headers.get("access-control-allow-origin"), "*");
  assert.equal((await att.json()).attestation.mint, SOL);

  assert.equal((await fetch(`${base}/attest`)).status, 400);
  assert.equal((await fetch(`${base}/attest?mint=bad!`)).status, 400);
  assert.equal((await fetch(`${base}/nope`)).status, 404);

  const market = await (await fetch(`${base}/market`)).json();
  assert.equal(market.tokens.length, 2);
  assert.equal(market.attribution, "Data by CoinGecko API");

  // SSE: first event arrives immediately.
  const ctrl = new AbortController();
  const feed = await fetch(`${base}/feed`, { signal: ctrl.signal });
  assert.equal(feed.headers.get("content-type"), "text/event-stream");
  const reader = feed.body!.getReader();
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  assert.match(text, /^event: market\ndata: \{/);
  ctrl.abort();
});

// --- native assets & precision ----------------------------------------------

test("tokens with coingecko_id are priced via /simple/price?ids= (native SOL)", async () => {
  const f = fakeFetch();
  const cg = new CoinGecko({ apiKey: API_KEY, fetchFn: f.fn, now: () => 0 });
  const cfg: TokenConfig = { ...tokens, tokens: [{ symbol: "USDC", mint: USDC }, { symbol: "SOL", mint: SOL, coingecko_id: "solana" }] };
  const oracle = new Oracle({ cg, key: key(), tokens: cfg, nowSecs: () => 1_765_281_600 });

  const r = await oracle.attest("SOL");
  assert.equal(r.attestation.mint, SOL, "still attests the SOL mint");
  assert.equal(r.attestation.price_usd_e6, "142410000");
  assert.equal(r.attestation.change_24h_bps, -450);
  assert.equal(r.display.market_cap_usd, 7.9e10, "native supply, not wSOL");
  assert.ok(r.source.endpoints.some((e) => e.startsWith("/simple/price?ids=solana&")));
  assert.ok(!r.source.endpoints.some((e) => e.startsWith("/simple/token_price")), "no contract lookup needed");

  const m = await oracle.market();
  assert.equal(m.tokens.find((t) => t.symbol === "SOL")!.market_cap_usd, 7.9e10);
  assert.equal(m.tokens.find((t) => t.symbol === "USDC")!.price_usd, 0.9998);
  assert.equal(m.source.endpoints.length, 3, "ids lookup + contract lookup + peg");
});

test("flags sub-cent prices whose signed micro-USD value lost precision", async () => {
  const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const fetchFn = (async (input: string | URL) => {
    const path = String(input).replace(PRO_BASE, "");
    if (path === "/ping") return Response.json({});
    if (path.startsWith("/simple/price")) return Response.json({ "usd-coin": { usd: 1, usd_24h_change: 0 } });
    return Response.json({
      [BONK.toLowerCase()]: { usd: 0.00000187, usd_24h_change: -3.03 },
      [SOL.toLowerCase()]: { usd: 142.37, usd_24h_change: -4.5 },
    });
  }) as typeof fetch;
  const cg = new CoinGecko({ apiKey: API_KEY, fetchFn });
  const oracle = new Oracle({ cg, key: key(), tokens });
  const r = await oracle.attest(BONK);
  assert.equal(r.attestation.price_usd_e6, "2");
  assert.equal(r.display.price_usd, 0.00000187, "exact float kept for display");
  assert.equal(r.display.price_e6_exact, false);
  assert.equal((await oracle.attest("SOL")).display.price_e6_exact, true);
});
