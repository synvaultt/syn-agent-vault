// Oracle core: CoinGecko data → signed 64-byte attestation.

import { readFileSync } from "node:fs";
import {
  type Attestation,
  decodeMint,
  ed25519InstructionData,
  encodeAttestation,
  pctToBps,
  sign,
  toE6,
} from "./attestation.ts";
import type { CoinGecko, TokenQuote } from "./coingecko.ts";
import type { OracleKey } from "./keys.ts";
import bs58 from "bs58";

export const ATTRIBUTION = "Data by CoinGecko API";

export interface TokenConfig {
  usdc: string;
  /**
   * `coingecko_id` (optional): price this mint via /simple/price?ids= instead of
   * the token-contract endpoint. Used for SOL, whose wSOL contract stats cover
   * only the wrapped supply.
   */
  tokens: { symbol: string; mint: string; coingecko_id?: string }[];
  aliases: Record<string, string>;
}

type Resolved = { requested: string; mint: string; symbol?: string; coingeckoId?: string; alias: boolean };

/**
 * Demo-only overrides. Every response produced while one is active carries a
 * `simulated` block so the app can label it; nothing here is ever presented
 * as real CoinGecko data.
 */
export interface Simulation {
  /** Override the USDC price (e.g. 0.97 for the depeg scenario). The ONLY override: asset prices and 24h changes are always real CoinGecko data. */
  usdcPrice?: number;
}

export function loadTokenConfig(path: string): TokenConfig {
  const cfg = JSON.parse(readFileSync(path, "utf8")) as TokenConfig;
  cfg.aliases ??= {};
  return cfg;
}

export class Oracle {
  readonly cg: CoinGecko;
  readonly key: OracleKey;
  readonly tokens: TokenConfig;
  simulation: Simulation;
  private nowSecs: () => number;

  constructor(opts: { cg: CoinGecko; key: OracleKey; tokens: TokenConfig; simulation?: Simulation; nowSecs?: () => number }) {
    this.cg = opts.cg;
    this.key = opts.key;
    this.tokens = opts.tokens;
    this.simulation = opts.simulation ?? {};
    this.nowSecs = opts.nowSecs ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Accepts a mainnet mint, a devnet alias, or a watched symbol (e.g. "SOL"). */
  resolve(input: string): Resolved {
    const bySymbol = this.tokens.tokens.find((t) => t.symbol.toLowerCase() === input.toLowerCase());
    if (bySymbol) {
      return { requested: input, mint: bySymbol.mint, symbol: bySymbol.symbol, coingeckoId: bySymbol.coingecko_id, alias: false };
    }
    decodeMint(input); // validates base58/32 bytes
    const mapped = this.tokens.aliases[input];
    const mint = mapped ?? input;
    const known = this.tokens.tokens.find((t) => t.mint === mint);
    return { requested: input, mint, symbol: known?.symbol, coingeckoId: known?.coingecko_id, alias: Boolean(mapped) };
  }

  /** Fetches quotes for resolved tokens, splitting coin-id vs token-contract lookups. */
  private async quotes(resolved: Resolved[]) {
    const ids = resolved.filter((r) => r.coingeckoId).map((r) => r.coingeckoId!);
    const mints = resolved.filter((r) => !r.coingeckoId).map((r) => r.mint);
    const [byId, byMint] = await Promise.all([
      ids.length ? this.cg.coinPrices(ids) : null,
      mints.length ? this.cg.tokenPrices(mints) : null,
    ]);
    const lookup = (r: Resolved): TokenQuote | undefined => {
      if (r.coingeckoId) {
        const q = byId?.data[r.coingeckoId];
        return q ? { mint: r.mint, ...q } : undefined;
      }
      return byMint?.data[r.mint];
    };
    const fetched = [byId, byMint].filter((f) => f !== null);
    return {
      lookup,
      endpoints: fetched.map((f) => f.endpoint),
      fetched_at: Math.min(...fetched.map((f) => f.fetched_at)),
      cached: fetched.every((f) => f.cached),
    };
  }

  simulationLabel(): null | { active: true; note: string; usdc_price: number } {
    const s = this.simulation;
    if (s.usdcPrice == null) return null;
    return {
      active: true,
      note: "SIMULATED for demo — USDC price overridden (depeg scenario); all other figures are real CoinGecko data",
      usdc_price: s.usdcPrice,
    };
  }

  async attest(input: string) {
    const r = this.resolve(input);
    const usdcMint = this.tokens.usdc;
    const isUsdc = r.mint === usdcMint;

    const [quotes, peg] = await Promise.all([this.quotes([r]), this.cg.usdcPeg()]);
    const q: TokenQuote | undefined = quotes.lookup(r);
    if (!q) throw new Error(`CoinGecko has no Solana price for ${r.mint}`);
    // Tokens outside tokens.json (e.g. a mover found via /movers): take the
    // symbol from CoinGecko's own coin index. Display only; best effort.
    const symbol = r.symbol ?? (await this.cg.solanaIndex().then((i) => i.data.byMint.get(r.mint)?.symbol, () => undefined));

    const sim = this.simulation;
    const usdcUsd = sim.usdcPrice ?? peg.data.usd;
    const assetUsd = isUsdc && sim.usdcPrice != null ? sim.usdcPrice : q.usd;
    const changeBps = pctToBps(q.usd_24h_change);

    const attestation: Attestation = {
      mint: r.mint,
      price_usd_e6: toE6(assetUsd),
      usdc_price_e6: toE6(usdcUsd),
      change_24h_bps: changeBps,
      ts: BigInt(this.nowSecs()),
    };
    const message = encodeAttestation(attestation);
    const signature = sign(message, this.key.secretKey);

    return {
      attestation: {
        mint: attestation.mint,
        price_usd_e6: attestation.price_usd_e6.toString(),
        usdc_price_e6: attestation.usdc_price_e6.toString(),
        change_24h_bps: Number(attestation.change_24h_bps),
        ts: Number(attestation.ts),
      },
      display: {
        symbol: symbol ?? null,
        price_usd: assetUsd,
        /**
         * False when micro-USD rounding changed the signed price by >1%
         * (sub-cent tokens like BONK). Policy is unaffected: USD value is
         * computed from the USDC spent, not from this price.
         */
        price_e6_exact: Math.abs(Number(attestation.price_usd_e6) / 1e6 - assetUsd) <= assetUsd * 0.01,
        change_24h_pct: Number(changeBps) / 100,
        usdc_usd: usdcUsd,
        volume_24h_usd: q.usd_24h_vol,
        market_cap_usd: q.usd_market_cap,
      },
      requested_mint: r.requested,
      priced_via_alias: r.alias,
      oracle_pubkey: this.key.address,
      message_b64: Buffer.from(message).toString("base64"),
      signature_b58: bs58.encode(signature),
      ed25519_ix: {
        program_id: "Ed25519SigVerify111111111111111111111111111",
        data_b64: Buffer.from(ed25519InstructionData(this.key.publicKey, signature, message)).toString("base64"),
      },
      source: {
        provider: "CoinGecko",
        plan: this.cg.resolvedPlan ?? null,
        endpoints: [...quotes.endpoints, peg.endpoint],
        fetched_at: Math.min(quotes.fetched_at, peg.fetched_at),
        cached: quotes.cached && peg.cached,
        coingecko_last_updated_at: q.last_updated_at,
      },
      simulated: this.simulationLabel(),
      attribution: ATTRIBUTION,
    };
  }

  /**
   * Real top movers in a CoinGecko category, restricted to coins with a Solana
   * mint (so they can be attested and bought through the vault). Unsigned.
   */
  async movers(opts: { category?: string; direction?: "losers" | "gainers"; limit?: number } = {}) {
    const category = opts.category ?? "solana-meme-coins";
    const direction = opts.direction ?? "losers";
    const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);
    const [mk, idx] = await Promise.all([this.cg.markets(category), this.cg.solanaIndex()]);
    const mints = { ...idx, data: idx.data.byId };
    const rows = mk.data
      .filter((c) => typeof c.price_change_percentage_24h === "number" && mints.data.has(c.id))
      .sort((a, b) => (direction === "losers" ? 1 : -1) * (a.price_change_percentage_24h! - b.price_change_percentage_24h!))
      .slice(0, limit)
      .map((c) => ({
        coingecko_id: c.id,
        symbol: c.symbol.toUpperCase(),
        name: c.name,
        mint: mints.data.get(c.id)!,
        price_usd: c.current_price,
        change_24h_pct: c.price_change_percentage_24h,
        market_cap_usd: c.market_cap,
        volume_24h_usd: c.total_volume,
      }));
    return {
      category,
      direction,
      movers: rows,
      source: { provider: "CoinGecko", endpoints: [mk.endpoint, mints.endpoint], fetched_at: Math.min(mk.fetched_at, mints.fetched_at) },
      simulated: null,
      attribution: ATTRIBUTION,
    };
  }

  /** Unsigned market snapshot for the app's market panel and the SSE feed. */
  async market(inputs?: string[]) {
    const resolved = (inputs?.length ? inputs : this.tokens.tokens.map((t) => t.mint)).map((i) => this.resolve(i));
    const [quotes, peg] = await Promise.all([this.quotes(resolved), this.cg.usdcPeg()]);
    const sim = this.simulation;
    const tokens = resolved.map((r) => {
      const q = quotes.lookup(r);
      return {
        symbol: r.symbol ?? null,
        mint: r.mint,
        price_usd: r.mint === this.tokens.usdc && sim.usdcPrice != null ? sim.usdcPrice : (q?.usd ?? null),
        change_24h_pct: q?.usd_24h_change ?? null,
        volume_24h_usd: q?.usd_24h_vol ?? null,
        market_cap_usd: q?.usd_market_cap ?? null,
        last_updated_at: q?.last_updated_at ?? null,
        simulated: r.mint === this.tokens.usdc && sim.usdcPrice != null,
      };
    });
    return {
      tokens,
      usdc_peg: {
        price_usd: sim.usdcPrice ?? peg.data.usd,
        real_price_usd: peg.data.usd,
        change_24h_pct: peg.data.usd_24h_change,
        simulated: sim.usdcPrice != null,
      },
      source: {
        provider: "CoinGecko",
        endpoints: [...quotes.endpoints, peg.endpoint],
        fetched_at: Math.min(quotes.fetched_at, peg.fetched_at),
      },
      simulated: this.simulationLabel(),
      oracle_pubkey: this.key.address,
      attribution: ATTRIBUTION,
    };
  }
}
