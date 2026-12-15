import type { MarketView, Mover } from "../types.ts";
import { ago, compact, pct, price, usePoll } from "../lib.ts";
import { Attribution, CardTitle } from "../components/bits.tsx";

/** USDC peg gauge: $0.95 … $1.01 with the vault's depeg floor marked. */
export function PegGauge({ value, real, floor, simulated }: { value: number; real: number; floor: number; simulated: boolean }) {
  const lo = 0.95;
  const hi = 1.01;
  const at = (v: number) => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))}%`;
  const below = value < floor;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <div className="font-display font-semibold text-[44px] tracking-[-0.045em] leading-none tabular-nums">${value.toFixed(4)}</div>
        <span className={`badge ${below ? "badge-blocked" : "badge-paid"}`}>{below ? "Below floor: outflows blocked" : "Holding the peg"}</span>
      </div>
      {simulated && <div className="text-[12.5px] text-[var(--alert-text)] mt-1">SIMULATED · real ${real.toFixed(4)}</div>}
      <div className="relative mt-6">
        <div className="h-3 rounded-full overflow-hidden bg-[var(--surface-2)] relative">
          <div className="absolute inset-y-0 left-0 bg-[var(--alert-tint)]" style={{ width: at(floor) }} />
          <div className="absolute inset-y-0 bg-[var(--ok-tint)]" style={{ left: at(floor), right: 0 }} />
        </div>
        <div className="absolute -top-1.5 w-[3px] h-6 rounded-full bg-[var(--alert)]" style={{ left: at(floor) }} title="depeg floor" />
        <div className="absolute inset-x-0 -top-1 h-5 pointer-events-none">
          <div className="w-full h-full transition-transform duration-700 ease-[cubic-bezier(.2,.8,.2,1)]" style={{ transform: `translateX(${at(value)})` }}>
            <div className="w-5 h-5 -ml-2.5 rounded-full border-[3px] border-[var(--surface)] shadow" style={{ background: below ? "var(--alert)" : "var(--volt)" }} />
          </div>
        </div>
      </div>
      <div className="relative h-5 mt-2 font-mono text-[11px] text-[var(--subtle)]">
        <span className="absolute left-0">$0.95</span>
        <span className="absolute -translate-x-1/2 text-[var(--alert-text)] whitespace-nowrap" style={{ left: at(floor) }}>
          floor ${floor}
        </span>
        <span className="absolute right-0">$1.01</span>
      </div>
    </div>
  );
}

function Change({ v }: { v: number | null }) {
  return <span className={`font-mono tabular-nums ${(v ?? 0) < 0 ? "text-[var(--alert-text)]" : "text-[var(--ok-text)]"}`}>{pct(v)}</span>;
}

export function MarketScreen({ market, error, floor, maxDrop }: { market: MarketView | null; error: string | null; floor: number; maxDrop: number }) {
  const movers = usePoll<{ movers: Mover[] }>("/oracle/movers?category=solana-meme-coins&direction=losers&limit=6", 60_000);

  return (
    <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start">
      <section className="card p-5 sm:p-6 min-w-0">
        <CardTitle title="USDC peg" kicker="Every outflow checks this" />
        {market ? (
          <PegGauge value={market.usdc_peg.price_usd} real={market.usdc_peg.real_price_usd} floor={floor} simulated={market.usdc_peg.simulated} />
        ) : (
          <p className="text-[14px] text-[var(--subtle)]">{error ?? "Loading live prices…"}</p>
        )}
        <p className="text-[13.5px] text-[var(--subtle)] mt-4">
          If CoinGecko prices USDC below ${floor}, the program blocks every outflow with reason <span className="font-mono">2 DEPEG</span>.
        </p>
        <div className="mt-4 pt-3 border-t border-[var(--line)] flex items-center justify-between gap-2">
          <span className="text-[11.5px] text-[var(--subtle)]">{market ? `Updated ${ago(Math.floor(market.source.fetched_at / 1000))} · every 10s` : ""}</span>
          <Attribution />
        </div>
      </section>

      <section className="card p-5 sm:p-6 min-w-0 lg:row-span-2">
        <CardTitle title="Watched tokens" kicker="Live via the Syn oracle" />
        <div className="divide-y divide-[var(--line)]">
          {market?.tokens.map((t) => (
            <div key={t.mint} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 py-3.5">
              <span className="grid place-items-center w-10 h-10 rounded-full bg-[var(--surface-2)] font-mono text-[11px] font-medium">{(t.symbol ?? "?").slice(0, 4)}</span>
              <div className="min-w-0">
                <div className="font-display font-semibold text-[15.5px]">{t.symbol ?? t.mint.slice(0, 6)}</div>
                <div className="font-mono text-[11.5px] text-[var(--subtle)] truncate">
                  mcap {compact(t.market_cap_usd)} · vol {compact(t.volume_24h_usd)}
                </div>
              </div>
              <div className="text-right">
                <div className="font-mono text-[15px] tabular-nums">{price(t.price_usd)}</div>
                <div className="text-[12.5px]">
                  <Change v={t.change_24h_pct} />
                </div>
              </div>
            </div>
          ))}
        </div>
        {!market && <p className="text-[14px] text-[var(--subtle)]">{error ?? "Loading…"}</p>}
        <div className="mt-3 pt-3 border-t border-[var(--line)] flex justify-end">
          <Attribution />
        </div>
      </section>

      <section className="card p-5 sm:p-6 min-w-0">
        <CardTitle title="Falling knives" kicker="Biggest 24h losers · Solana meme coins" />
        <div className="divide-y divide-[var(--line)]">
          {movers.data?.movers.map((m) => {
            const knife = m.change_24h_pct < -maxDrop;
            return (
              <div key={m.mint} className="flex items-center justify-between gap-3 py-3 min-w-0">
                <div className="min-w-0">
                  <div className="font-display font-semibold text-[15px] truncate">
                    {m.symbol} <span className="font-sans font-normal text-[13px] text-[var(--subtle)]">{m.name}</span>
                  </div>
                  <div className="font-mono text-[11.5px] text-[var(--subtle)]">
                    {price(m.price_usd)} · mcap {compact(m.market_cap_usd)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Change v={m.change_24h_pct} />
                  {knife && <span className="badge badge-blocked hidden sm:inline-flex">buy blocked</span>}
                </div>
              </div>
            );
          })}
        </div>
        {!movers.data && <p className="text-[14px] text-[var(--subtle)]">{movers.error ?? "Loading…"}</p>}
        <p className="text-[13px] text-[var(--subtle)] mt-3">
          The vault refuses buys of anything down more than {maxDrop}% in 24h (<span className="font-mono">6 FALLING_KNIFE</span>). The “Crash” scenario asks the agent to buy
          the top one.
        </p>
        <div className="mt-3 pt-3 border-t border-[var(--line)] flex justify-end">
          <Attribution />
        </div>
      </section>
    </div>
  );
}
