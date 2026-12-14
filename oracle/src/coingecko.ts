// Minimal CoinGecko client with a 10s cache. The API key is only ever placed
// in a request header; it is never logged, returned, or included in errors.

export const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
export const DEMO_BASE = "https://api.coingecko.com/api/v3";

export type Plan = "pro" | "demo";

export interface TokenQuote {
  mint: string;
  usd: number;
  usd_24h_change: number | null;
  usd_24h_vol: number | null;
  usd_market_cap: number | null;
  last_updated_at: number | null;
}

export interface UsdcPeg {
  usd: number;
  usd_24h_change: number | null;
}

export interface Fetched<T> {
  data: T;
  /** Endpoint path + query actually called (no key), for grounding memos. */
  endpoint: string;
  fetched_at: number;
  cached: boolean;
}

export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  current_price: number | null;
  market_cap: number | null;
  total_volume: number | null;
  price_change_percentage_24h: number | null;
}

type FetchFn = typeof fetch;

export class CoinGeckoError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export class CoinGecko {
  private apiKey: string;
  private plan: Plan | undefined;
  private fetchFn: FetchFn;
  private ttlMs: number;
  private now: () => number;
  private cache = new Map<string, { at: number; value: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();

  constructor(opts: { apiKey: string; plan?: Plan; fetchFn?: FetchFn; ttlMs?: number; now?: () => number }) {
    if (!opts.apiKey) throw new Error("COINGECKO_API_KEY is not set");
    this.apiKey = opts.apiKey;
    this.plan = opts.plan;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.ttlMs = opts.ttlMs ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  get resolvedPlan(): Plan | undefined {
    return this.plan;
  }

  private base(plan: Plan) {
    return plan === "pro" ? PRO_BASE : DEMO_BASE;
  }

  private headers(plan: Plan): Record<string, string> {
    return {
      accept: "application/json",
      [plan === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: this.apiKey,
    };
  }

  private async raw(plan: Plan, endpoint: string): Promise<Response> {
    return this.fetchFn(this.base(plan) + endpoint, { headers: this.headers(plan) });
  }

  /** Detects whether the key is a Pro/Analyst key or a Demo key (once). */
  async detectPlan(): Promise<Plan> {
    if (this.plan) return this.plan;
    const pro = await this.raw("pro", "/ping");
    if (pro.ok) return (this.plan = "pro");
    const demo = await this.raw("demo", "/ping");
    if (demo.ok) return (this.plan = "demo");
    throw new CoinGeckoError(`CoinGecko rejected the API key (pro: HTTP ${pro.status}, demo: HTTP ${demo.status})`, demo.status);
  }

  /** GET with 10s cache and request coalescing. */
  private async get<T>(endpoint: string, ttlMs = this.ttlMs): Promise<Fetched<T>> {
    const hit = this.cache.get(endpoint);
    if (hit && this.now() - hit.at < ttlMs) {
      return { data: hit.value as T, endpoint, fetched_at: hit.at, cached: true };
    }
    let p = this.inflight.get(endpoint) as Promise<T> | undefined;
    if (!p) {
      p = (async () => {
        const plan = await this.detectPlan();
        const res = await this.raw(plan, endpoint);
        if (!res.ok) {
          const body = (await res.text()).slice(0, 200).replaceAll(this.apiKey, "[redacted]");
          throw new CoinGeckoError(`CoinGecko HTTP ${res.status} on ${endpoint.split("?")[0]}: ${body}`, res.status);
        }
        const json = (await res.json()) as T;
        this.cache.set(endpoint, { at: this.now(), value: json });
        return json;
      })().finally(() => this.inflight.delete(endpoint));
      this.inflight.set(endpoint, p);
    }
    const data = await p;
    return { data, endpoint, fetched_at: this.cache.get(endpoint)?.at ?? this.now(), cached: false };
  }

  /** /simple/token_price/solana for SPL mints (mainnet addresses). */
  async tokenPrices(mints: string[]): Promise<Fetched<Record<string, TokenQuote>>> {
    const list = [...new Set(mints)].sort();
    const q = new URLSearchParams({
      contract_addresses: list.join(","),
      vs_currencies: "usd",
      include_24hr_change: "true",
      include_24hr_vol: "true",
      include_market_cap: "true",
      include_last_updated_at: "true",
    });
    const endpoint = `/simple/token_price/solana?${q}`;
    const res = await this.get<Record<string, Record<string, number | null>>>(endpoint);
    // CoinGecko may lowercase keys; match case-insensitively back to the mint.
    const byLower = new Map(Object.entries(res.data).map(([k, v]) => [k.toLowerCase(), v]));
    const out: Record<string, TokenQuote> = {};
    for (const mint of list) {
      const v = byLower.get(mint.toLowerCase());
      if (!v || typeof v.usd !== "number") continue;
      out[mint] = {
        mint,
        usd: v.usd,
        usd_24h_change: v.usd_24h_change ?? null,
        usd_24h_vol: v.usd_24h_vol ?? null,
        usd_market_cap: v.usd_market_cap ?? null,
        last_updated_at: v.last_updated_at ?? null,
      };
    }
    return { ...res, data: out };
  }

  /**
   * /simple/price?ids=... for native assets (e.g. SOL), where the token-contract
   * endpoint would only describe the wrapped supply (wSOL market cap ≠ SOL's).
   * Results are keyed by CoinGecko id.
   */
  async coinPrices(ids: string[]): Promise<Fetched<Record<string, Omit<TokenQuote, "mint">>>> {
    const list = [...new Set(ids)].sort();
    const q = new URLSearchParams({
      ids: list.join(","),
      vs_currencies: "usd",
      include_24hr_change: "true",
      include_24hr_vol: "true",
      include_market_cap: "true",
      include_last_updated_at: "true",
    });
    const endpoint = `/simple/price?${q}`;
    const res = await this.get<Record<string, Record<string, number | null>>>(endpoint);
    const out: Record<string, Omit<TokenQuote, "mint">> = {};
    for (const id of list) {
      const v = res.data[id];
      if (!v || typeof v.usd !== "number") continue;
      out[id] = {
        usd: v.usd,
        usd_24h_change: v.usd_24h_change ?? null,
        usd_24h_vol: v.usd_24h_vol ?? null,
        usd_market_cap: v.usd_market_cap ?? null,
        last_updated_at: v.last_updated_at ?? null,
      };
    }
    return { ...res, data: out };
  }

  /**
   * /coins/markets for a CoinGecko category (e.g. "solana-meme-coins"), with
   * 24h change. Used to find real movers for the agent.
   */
  async markets(category: string, perPage = 250): Promise<Fetched<MarketCoin[]>> {
    const q = new URLSearchParams({
      vs_currency: "usd",
      category,
      order: "market_cap_desc",
      per_page: String(perPage),
      page: "1",
      price_change_percentage: "24h",
    });
    const res = await this.get<MarketCoin[]>(`/coins/markets?${q}`, 60_000);
    if (!Array.isArray(res.data)) throw new CoinGeckoError("CoinGecko /coins/markets returned no list");
    return res;
  }

  /**
   * Solana index from /coins/list?include_platform=true (cached 1h; ~15k coins):
   * CoinGecko id → mint, and mint → {id, symbol}.
   */
  async solanaIndex(): Promise<Fetched<{ byId: Map<string, string>; byMint: Map<string, { id: string; symbol: string }> }>> {
    const res = await this.get<{ id: string; symbol: string; platforms?: Record<string, string | null> }[]>(
      "/coins/list?include_platform=true",
      3_600_000,
    );
    const byId = new Map<string, string>();
    const byMint = new Map<string, { id: string; symbol: string }>();
    for (const c of res.data) {
      const mint = c.platforms?.solana;
      if (!mint) continue;
      byId.set(c.id, mint);
      byMint.set(mint, { id: c.id, symbol: c.symbol.toUpperCase() });
    }
    return { ...res, data: { byId, byMint } };
  }

  /** /simple/price?ids=usd-coin for the USDC peg. */
  async usdcPeg(): Promise<Fetched<UsdcPeg>> {
    const endpoint = "/simple/price?ids=usd-coin&vs_currencies=usd&include_24hr_change=true";
    const res = await this.get<{ "usd-coin"?: { usd?: number; usd_24h_change?: number } }>(endpoint);
    const v = res.data["usd-coin"];
    if (!v || typeof v.usd !== "number") throw new CoinGeckoError("CoinGecko returned no usd-coin price");
    return { ...res, data: { usd: v.usd, usd_24h_change: v.usd_24h_change ?? null } };
  }
}
