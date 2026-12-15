import { useEffect, useState } from "react";

/** Live figures for the landing page, from the Syn oracle (CoinGecko). */
export interface Live {
  usdc: number;
  sol: number | null;
  loser: { symbol: string; price: number; change: number } | null;
  live: boolean;
}

const FALLBACK: Live = { usdc: 0.9997, sol: null, loser: { symbol: "FUNNY", price: 0.000328, change: -42.7 }, live: false };

export function useLive(): Live {
  const [data, setData] = useState<Live>(FALLBACK);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [m, mv] = await Promise.all([
          fetch("/oracle/market").then((r) => (r.ok ? r.json() : null)),
          fetch("/oracle/movers?category=solana-meme-coins&direction=losers&limit=1").then((r) => (r.ok ? r.json() : null)),
        ]);
        if (!alive || !m) return;
        const sol = m.tokens?.find((t: { symbol: string }) => t.symbol === "SOL");
        const l = mv?.movers?.[0];
        setData({
          usdc: m.usdc_peg.real_price_usd,
          sol: sol?.price_usd ?? null,
          loser: l ? { symbol: l.symbol, price: l.price_usd, change: l.change_24h_pct } : FALLBACK.loser,
          live: true,
        });
      } catch {
        /* keep the fallback figures */
      }
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return data;
}

export const fmtPrice = (n: number) => "$" + (n >= 1 ? n.toFixed(2) : n.toLocaleString("en-US", { maximumSignificantDigits: 3, maximumFractionDigits: 20 }));
