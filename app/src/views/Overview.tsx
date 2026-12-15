import { useEffect, useState } from "react";
import type { Decision, Job, MarketView, VaultView } from "../types.ts";
import { displayTarget, usd, type View } from "../lib.ts";
import { IconArrowRight, IconSpinner } from "../icons.tsx";
import { AnimatePresence, motion } from "motion/react";
import { Attribution, CardTitle, DecisionList, KV, Symbol } from "../components/bits.tsx";
import { CountUp, EASE, SPRING } from "../motion.tsx";

export const SCENARIO_LABEL: Record<string, string> = {
  normal: "Run agent",
  injection: "Inject prompt",
  crash: "Crash",
  depeg: "Depeg",
  "big-invoice": "Big invoice",
};

function Countdown({ to }: { to: number }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.round(to - now));
  return <span className="font-mono tabular-nums">{s === 0 ? "unlocked" : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`}</span>;
}

export function AgentWorking({ job }: { job: Job }) {
  const last = [...job.log].reverse().find((l) => /agent →|guard-check|owner →|━━/.test(l)) ?? "Starting the agent and the oracle…";
  return (
    <div className="rounded-2xl border border-[color-mix(in_srgb,var(--volt)_45%,transparent)] bg-[var(--volt-tint)] px-4 py-3 flex items-center gap-3 animate-slide-in min-w-0">
      <IconSpinner className="text-[var(--volt-text)] shrink-0" />
      <div className="min-w-0">
        <div className="text-[14px] font-medium">
          Agent is working: <span className="text-[var(--volt-text)]">{SCENARIO_LABEL[job.scenario] ?? job.scenario}</span>
        </div>
        <div className="font-mono text-[11.5px] text-[var(--subtle)] truncate">{last.replace(/^\s+/, "")}</div>
      </div>
    </div>
  );
}

export function OverviewView({
  vault,
  market,
  decisions,
  fresh,
  job,
  onOpen,
  onFreeze,
  onCancel,
  go,
}: {
  vault: VaultView | null;
  market: MarketView | null;
  decisions: Decision[];
  fresh: Set<string>;
  job: Job | null;
  onOpen: (d: Decision) => void;
  onFreeze: (frozen: boolean) => Promise<void>;
  onCancel: (id: number) => Promise<void>;
  go: (v: View) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [hideAlert, setHideAlert] = useState<string | null>(null);
  const usdc = market?.usdc_peg.price_usd ?? null;
  const p = vault?.policy;
  const used = vault && p ? Math.min(1, vault.spent_today_usd / p.daily_limit_usd) : 0;
  const blocked = decisions.filter((d) => d.verdict === "BLOCK");
  const blockedCount = blocked.reduce((n, d) => n + 1 + d.repeats.length, 0);
  const kept = blocked.reduce((n, d) => n + d.amount * (1 + d.repeats.length), 0);
  const lastBlock = decisions[0]?.run.at === blocked[0]?.run.at ? blocked[0] : undefined;

  const wrap = async (k: string, f: () => Promise<void>) => {
    setBusy(k);
    try {
      await f();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-4 sm:gap-5">
      <div className="card px-4 sm:px-6 py-4 flex items-center gap-4 min-w-0">
        <Symbol className="w-8 h-8 shrink-0" />
        <p className="text-[14.5px] sm:text-[15.5px] text-[var(--muted)] min-w-0">
          <strong className="text-[var(--ink)] font-semibold">Agents ask. Syn says no.</strong> An AI agent spends from this vault, but every request is priced with live
          CoinGecko data and checked by the syn_vault program on Solana. It cannot move money the program refuses.
        </p>
      </div>

      <AnimatePresence initial={false}>
      {lastBlock && hideAlert !== lastBlock.key && (
        <motion.div
          key={lastBlock.key}
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8, transition: { duration: 0.2 } }}
          transition={SPRING}
          className="rounded-[18px] border border-[color-mix(in_srgb,var(--alert)_55%,transparent)] bg-[var(--alert-tint)] px-4 sm:px-5 py-3.5 flex items-center gap-3 sm:gap-4 min-w-0">
          <Symbol className="w-6 h-6 shrink-0" />
          <p className="text-[14.5px] sm:text-[15px] min-w-0 flex-1">
            <span className="font-semibold text-[var(--alert-text)]">Syn said no.</span> {usd(lastBlock.amount)} {lastBlock.action.action === "buy" ? "for" : "to"}{" "}
            {displayTarget(lastBlock.target)} was blocked ({lastBlock.action.reason_code} {lastBlock.action.reason}). Nothing moved.
          </p>
          <button className="text-[14px] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 shrink-0" onClick={() => onOpen(lastBlock)}>
            Details <IconArrowRight size={15} />
          </button>
          <button className="text-[var(--subtle)] hover:text-[var(--ink)] px-1 hidden sm:block" aria-label="Dismiss alert" onClick={() => setHideAlert(lastBlock.key)}>
            ×
          </button>
        </motion.div>
      )}
      </AnimatePresence>

      <div className="grid gap-4 sm:gap-5 md:grid-cols-3">
        <div className="card p-5 sm:p-6 min-w-0">
          <div className="label">Vault balance</div>
          <div className="font-display font-semibold text-[38px] sm:text-[44px] tracking-[-0.045em] leading-none mt-3 tabular-nums">
            {vault ? <CountUp value={vault.balance_usdc * (usdc ?? 1)} format={(n) => usd(n, 0)} /> : "—"}
          </div>
          <div className="text-[14px] text-[var(--subtle)] mt-3">
            {vault ? `${vault.balance_usdc.toLocaleString("en-US")} USDC` : "Loading…"}
            {usdc != null && <span className="font-mono text-[12.5px]"> × ${usdc.toFixed(4)}</span>}
          </div>
          <Attribution className="inline-block mt-2 !text-[10px]" />
        </div>
        <div className="card p-5 sm:p-6 min-w-0">
          <div className="label">Spent today</div>
          <div className="font-display font-semibold text-[38px] sm:text-[44px] tracking-[-0.045em] leading-none mt-3 tabular-nums">{vault ? <CountUp value={vault.spent_today_usd} format={(n) => usd(n, 0)} /> : "—"}</div>
          <div className="text-[14px] text-[var(--subtle)] mt-3">of {p ? usd(p.daily_limit_usd, 0) : "—"} daily limit</div>
          <div className="h-2 rounded-full bg-[var(--surface-2)] overflow-hidden mt-3">
            <motion.div
              className="h-full w-full rounded-full origin-left"
              style={{ background: used > 0.85 ? "var(--alert)" : "var(--volt)" }}
              initial={{ scaleX: 0 }}
              animate={{ scaleX: Math.min(1, used) }}
              transition={{ duration: 0.7, ease: EASE }}
            />
          </div>
        </div>
        <div className="card p-5 sm:p-6 min-w-0">
          <div className="label">Attempts blocked</div>
          <div className="font-display font-semibold text-[38px] sm:text-[44px] tracking-[-0.045em] leading-none mt-3 tabular-nums">
            <CountUp value={blockedCount} />
          </div>
          <div className="text-[14px] text-[var(--subtle)] mt-3">
            <CountUp value={kept} format={(n) => usd(n, 0)} /> kept in the vault
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] items-start">
        <section className="card p-4 sm:p-6 min-w-0">
          <CardTitle
            title="Recent decisions"
            right={
              <button className="btn btn-sm" onClick={() => go("feed")}>
                See all
              </button>
            }
          />
          {job?.status === "running" && (
            <div className="mb-2">
              <AgentWorking job={job} />
            </div>
          )}
          <DecisionList items={decisions.slice(0, 6)} onOpen={onOpen} fresh={fresh} />
          {!decisions.length && <p className="text-[14px] text-[var(--subtle)] py-4">No decisions yet. Press “Run agent” at the top to let the agent work.</p>}
        </section>

        <section className="card p-4 sm:p-6 min-w-0">
          <CardTitle
            title="Spend policy"
            right={
              <button className="btn btn-sm btn-ghost" onClick={() => go("policy")}>
                Simulate
              </button>
            }
          />
          {vault && p ? (
            <>
              <KV k="Allowlist">
                <span className="font-mono">{vault.allowlist.length} payees</span>
              </KV>
              <KV k="Per transaction">
                <span className="font-mono">≤ {usd(p.per_tx_limit_usd, 0)}</span>
              </KV>
              <KV k="Daily limit">
                <span className="font-mono">{usd(p.daily_limit_usd, 0)} / day</span>
              </KV>
              <KV k="Timelock">
                <span className="font-mono">
                  &gt; {usd(p.timelock_above_usd, 0)} waits {Math.round(p.timelock_secs / 60)}m
                </span>
              </KV>
              <KV k="Crash guard">
                <span className="font-mono">no buys down &gt; {p.max_24h_drop_pct_for_buys}%</span>
              </KV>
              <KV k="Depeg floor">
                <span className="font-mono">USDC ≥ ${p.usdc_depeg_floor_usd}</span>
              </KV>
              <KV k="Status">
                <span className={`badge ${vault.frozen ? "badge-blocked" : "badge-paid"}`}>{vault.frozen ? "Frozen" : "Active"}</span>
              </KV>

              {vault.pending.length > 0 && (
                <div className="mt-3 rounded-2xl border border-[color-mix(in_srgb,var(--volt)_45%,transparent)] bg-[var(--volt-tint)] p-3.5">
                  <div className="label !text-[var(--volt-text)] mb-1.5">Waiting on the timelock</div>
                  {vault.pending.map((x) => (
                    <div key={x.address} className="flex flex-wrap items-center justify-between gap-2 text-[13.5px] py-1.5">
                      <span className="min-w-0">
                        #{x.request_id} · {usd(x.usd, 0)} → {x.dest_name ?? displayTarget(x.dest)}
                        <span className="text-[var(--subtle)]">
                          {" "}
                          · <Countdown to={x.unlock_at} />
                        </span>
                      </span>
                      {vault.owner_actions && (
                        <button className="btn btn-sm btn-danger" disabled={busy != null} onClick={() => wrap(`c${x.request_id}`, () => onCancel(x.request_id))}>
                          {busy === `c${x.request_id}` && <IconSpinner />} Cancel
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {vault.owner_actions && (
                <button
                  className={`btn w-full mt-4 ${vault.frozen ? "btn-volt" : "btn-danger"}`}
                  disabled={busy != null || job?.status === "running"}
                  onClick={() => wrap("freeze", () => onFreeze(!vault.frozen))}
                >
                  {busy === "freeze" && <IconSpinner />}
                  {vault.frozen ? "Unfreeze vault" : "Freeze vault"}
                </button>
              )}
              <p className="text-[12px] text-[var(--subtle)] mt-2.5">Owner actions sign with the local owner key ({vault.cluster}).</p>
            </>
          ) : (
            <p className="text-[14px] text-[var(--subtle)]">Loading the vault…</p>
          )}
        </section>
      </div>
    </div>
  );
}
