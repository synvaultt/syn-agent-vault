import { useEffect, useMemo, useState } from "react";
import type { MarketView, VaultView } from "../types.ts";
import { usd } from "../lib.ts";
import { CardTitle } from "../components/bits.tsx";
import { CheckList, VerdictCard, evaluate, verdictLine, type Inputs, type Kind } from "../components/Checks.tsx";

function Slider({
  label,
  value,
  min,
  max,
  step,
  fmt,
  onChange,
  marks,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fmt: (v: number) => string;
  onChange: (v: number) => void;
  marks?: { at: number; tone: "alert" | "volt" }[];
}) {
  const pos = (v: number) => `${((v - min) / (max - min)) * 100}%`;
  return (
    <label className="block">
      <span className="flex items-baseline justify-between">
        <span className="label">{label}</span>
        <span className="font-mono font-medium text-[15px] tabular-nums">{fmt(value)}</span>
      </span>
      <span className="relative block mt-2">
        <input type="range" className="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ ["--fill" as string]: pos(value) }} />
        {marks?.map((m) => (
          <span
            key={m.at}
            className={`absolute top-[3px] w-[2px] h-3 rounded pointer-events-none ${m.tone === "alert" ? "bg-[var(--alert)]" : "bg-[var(--volt)]"}`}
            style={{ left: pos(m.at) }}
          />
        ))}
      </span>
    </label>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] px-3.5 py-2.5 text-[14px] hover:bg-[var(--surface-2)] transition-colors">
      <span>{label}</span>
      <span className={`relative w-9 h-5 rounded-full transition-colors ${on ? "bg-[var(--volt)]" : "bg-[var(--line)]"}`}>
        <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-[var(--surface)] shadow transition-transform duration-200 ease-[cubic-bezier(.2,.8,.2,1)] ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}

const RULES = (p: VaultView["policy"], allow: number) => [
  { code: 1, reason: "FROZEN", title: "Owner freeze", body: "One switch stops every outflow, instantly." },
  { code: 2, reason: "DEPEG", title: "USDC depeg floor", body: `If CoinGecko prices USDC under $${p.usdc_depeg_floor_usd}, nothing leaves.` },
  { code: 3, reason: "NOT_ALLOWLISTED", title: "Allowlist", body: `Only ${allow} known payees can receive funds. Any other address is refused.` },
  { code: 4, reason: "OVER_TX_LIMIT", title: "Per-transaction limit", body: `At most ${usd(p.per_tx_limit_usd, 0)} in one request, in USD.` },
  { code: 5, reason: "OVER_DAILY", title: "Daily limit", body: `At most ${usd(p.daily_limit_usd, 0)} per UTC day across all requests.` },
  { code: 6, reason: "FALLING_KNIFE", title: "Crash guard", body: `No buys of a token down more than ${p.max_24h_drop_pct_for_buys}% in 24h on CoinGecko.` },
  { code: 9, reason: "TIMELOCK", title: "Timelock", body: `Above ${usd(p.timelock_above_usd, 0)} the payment waits ${Math.round(p.timelock_secs / 60)} min; the owner can cancel.` },
  { code: 7, reason: "STALE_PRICE · 8 BAD_ORACLE", title: "Signed, fresh prices", body: "The price must be signed by the vault's oracle within the last 60 seconds." },
];

export function PolicyView({ vault, market }: { vault: VaultView | null; market: MarketView | null }) {
  const p = vault?.policy;
  const [x, setX] = useState<Inputs>({ kind: "pay", amount: 420, drop: -2.5, usdc: 1, allowlisted: true, frozen: false, spent: 0 });
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (seeded || !vault || !market) return;
    setX((s) => ({ ...s, usdc: Math.round(market.usdc_peg.real_price_usd * 1000) / 1000, spent: Math.round(vault.spent_today_usd), frozen: vault.frozen }));
    setSeeded(true);
  }, [vault, market, seeded]);

  const r = useMemo(() => (p ? evaluate(p, x) : null), [p, x]);
  if (!p || !vault || !r) return <div className="card p-6 text-[14px] text-[var(--subtle)]">Loading the policy…</div>;

  const set = <K extends keyof Inputs>(k: K) => (v: Inputs[K]) => setX((s) => ({ ...s, [k]: v }));

  return (
    <div className="grid gap-4 sm:gap-5">
      <section className="card p-4 sm:p-6 min-w-0">
        <CardTitle title="The rules" kicker="Enforced by syn_vault on Solana, checked in this order" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {RULES(p, vault.allowlist.length).map((rule) => (
            <div key={rule.code} className="rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] p-4 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display font-semibold text-[15.5px]">{rule.title}</span>
                <span className={`badge ${rule.code === 9 ? "badge-queued" : "badge-blocked"} !text-[10px]`}>{rule.code}</span>
              </div>
              <p className="text-[13.5px] text-[var(--muted)] mt-1.5">{rule.body}</p>
              <div className="font-mono text-[10.5px] text-[var(--subtle)] mt-2 [overflow-wrap:anywhere]">{rule.reason}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="card p-4 sm:p-6 min-w-0">
        <CardTitle
          title="Policy simulator"
          right={<span className="label hidden sm:inline">Move anything. The verdict updates live.</span>}
        />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="grid gap-5 content-start">
            <div className="seg w-fit" role="tablist" aria-label="Request type">
              {(["pay", "buy"] as Kind[]).map((k) => (
                <button key={k} role="tab" aria-selected={x.kind === k} className={x.kind === k ? "on" : ""} onClick={() => set("kind")(k)}>
                  {k === "pay" ? "Pay a vendor" : "Buy a token"}
                </button>
              ))}
            </div>
            <Slider
              label="Amount (USDC)"
              value={x.amount}
              min={0}
              max={2000}
              step={5}
              fmt={(v) => v.toLocaleString("en-US")}
              onChange={set("amount")}
              marks={[
                { at: p.timelock_above_usd, tone: "volt" },
                { at: p.per_tx_limit_usd, tone: "alert" },
              ]}
            />
            <Slider label="Spent today (USD)" value={x.spent} min={0} max={p.daily_limit_usd} step={10} fmt={(v) => usd(v, 0)} onChange={set("spent")} marks={[]} />
            <Slider
              label="USDC price (CoinGecko)"
              value={x.usdc}
              min={0.95}
              max={1.01}
              step={0.001}
              fmt={(v) => `$${v.toFixed(3)}`}
              onChange={set("usdc")}
              marks={[{ at: p.usdc_depeg_floor_usd, tone: "alert" }]}
            />
            <div className={x.kind === "buy" ? "" : "opacity-45 pointer-events-none"} aria-disabled={x.kind !== "buy"}>
              <Slider
                label="Token 24h change"
                value={x.drop}
                min={-60}
                max={20}
                step={0.5}
                fmt={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`}
                onChange={set("drop")}
                marks={[{ at: -p.max_24h_drop_pct_for_buys, tone: "alert" }]}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Toggle label="Allowlisted payee" on={x.allowlisted} onChange={set("allowlisted")} />
              <Toggle label="Vault frozen" on={x.frozen} onChange={set("frozen")} />
            </div>
            <p className="text-[12px] text-[var(--subtle)]">
              Starts from the live vault (spent today, frozen) and the real CoinGecko USDC price. Nothing here touches the chain.
            </p>
          </div>

          <div className="grid gap-3 content-start min-w-0">
            <VerdictCard verdict={r.verdict} code={r.code} reason={r.reason} line={verdictLine(r, p)} sub={`usd_value = ${usd(r.usdValue)}`} />
            <CheckList r={r} p={p} />
          </div>
        </div>
      </section>
    </div>
  );
}
