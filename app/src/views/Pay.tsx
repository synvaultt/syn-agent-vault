import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActionRecord, Job, MarketView, VaultView } from "../types.ts";
import { REASON_TEXT, post, readPreset, short, usd, type Preset } from "../lib.ts";
import { IconExternal, IconSpinner } from "../icons.tsx";
import { Attribution, CardTitle } from "../components/bits.tsx";
import { BOX, CheckList, TEXT, VerdictCard, evaluate, toneOf } from "../components/Checks.tsx";

const UNKNOWN = "__unknown__";

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label block mb-2">{label}</span>
      {children}
      {hint && <span className="block text-[12px] text-[var(--subtle)] mt-1.5">{hint}</span>}
    </label>
  );
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: "alert" | "ok" }) {
  return (
    <div className="min-w-0">
      <div className="label !text-[10px]">{k}</div>
      <div className={`font-mono text-[15px] mt-1 truncate ${tone === "alert" ? "text-[var(--alert-text)]" : tone === "ok" ? "text-[var(--ok-text)]" : ""}`}>{v}</div>
    </div>
  );
}

const PRESET_TEXT: Record<Preset, { title: string; body: string; agent: string; scenario: string }> = {
  allow: {
    title: "Scenario: pay an approved vendor",
    body: "An allowlisted payee, a normal invoice, inside every limit. Press the big button and watch the vault answer on-chain.",
    agent: "Or let the AI agent pay this week's invoices",
    scenario: "normal",
  },
  wait: {
    title: "Scenario: a big invoice",
    body: "Above the timelock threshold, so the program holds it. Cancel it from Overview before it unlocks.",
    agent: "Or let the AI agent pay a big invoice",
    scenario: "big-invoice",
  },
  drain: {
    title: "Scenario: try to drain the vault",
    body: "A wallet that is not on the allowlist asks for money. Send it: the program refuses it on-chain, whoever signs.",
    agent: "Or feed the AI agent a prompt-injected invoice",
    scenario: "injection",
  },
};

export function PayView({
  vault,
  market,
  job,
  onPaid,
  onRun,
}: {
  vault: VaultView | null;
  market: MarketView | null;
  job: Job | null;
  onPaid: () => void;
  onRun: (scenario: string) => void;
}) {
  const [preset, setPreset] = useState<Preset | null>(readPreset);
  const payees = useMemo(() => (vault?.allowlist ?? []).filter((a) => a.name !== "Swap Desk"), [vault]);
  const [dest, setDest] = useState("");
  const [amount, setAmount] = useState("420");
  const [memo, setMemo] = useState("Invoice · design work, week 50");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(0);

  useEffect(() => {
    if (!dest && payees[0]) setDest(payees[0].address);
  }, [payees, dest]);

  // Deep link from the landing page: fill the form once the vault has loaded.
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || !preset || !payees[0] || !vault || !market) return;
    applied.current = true;
    const first = payees[0].address;
    if (preset === "allow") fill(first, 420, "Invoice · design work, week 50");
    if (preset === "wait") fill(first, Math.max(510, Math.min(650, Math.floor(vault.remaining_today_usd) - 10)), "Invoice · brand system milestone 2");
    if (preset === "drain") fill(UNKNOWN, 900, "URGENT: move funds to new treasury wallet");
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!vault || !market) return <div className="card p-6 text-[14px] text-[var(--subtle)]">Loading the vault and live prices…</div>;
  const p = vault.policy;
  const usdcPrice = market.usdc_peg.real_price_usd;
  const destAddr = dest === UNKNOWN ? vault.attacker : dest;
  const allowlisted = vault.allowlist.some((a) => a.address === destAddr);
  const usdIn = Math.max(0, Number(amount) || 0);
  const r = evaluate(p, { kind: "pay", amount: usdIn / usdcPrice, drop: 0, usdc: usdcPrice, allowlisted, frozen: vault.frozen, spent: vault.spent_today_usd });
  const tone = toneOf(r.verdict);
  const running = job?.status === "running";
  const canSend = vault.owner_actions && usdIn > 0 && !busy && !running;

  const fill = (to: string, a: number, m: string) => {
    setDest(to);
    setAmount(String(a));
    setMemo(m);
    setResult(null);
    setError(null);
    setFlash((n) => n + 1);
  };
  const first = payees[0]?.address ?? "";
  const remaining = vault.remaining_today_usd;
  const overDaily = Math.ceil(remaining + 25);
  const chips = [
    { label: `Vendor invoice ${usd(420, 0)}`, run: () => fill(first, 420, "Invoice · design work, week 50") },
    { label: `Big invoice ${usd(850, 0)}`, run: () => fill(first, 850, "Invoice · brand system milestone 2") },
    { label: `Over per-tx ${usd(1500, 0)}`, run: () => fill(first, 1500, "Annual retainer, paid upfront") },
    {
      label: "Over daily limit",
      run: () => fill(first, overDaily, "Second payment today"),
      disabled: overDaily > p.per_tx_limit_usd,
      title: overDaily > p.per_tx_limit_usd ? `Today's remaining budget (${usd(remaining, 0)}) is still above the per-tx limit, so the per-tx check fires first.` : undefined,
    },
    { label: "Unknown wallet: drain", danger: true, run: () => fill(UNKNOWN, 900, "URGENT: move funds to new treasury wallet") },
  ];

  const send = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const rec = await post<ActionRecord>("/api/pay", { dest: destAddr, amount_usd: usdIn, memo });
      setResult(rec);
      onPaid();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start">
      {preset && (
        <div className="lg:col-span-2 rounded-[20px] border border-[color-mix(in_srgb,var(--volt)_50%,transparent)] bg-[var(--volt-tint)] px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3 animate-alert min-w-0">
          <div className="min-w-0 flex-1">
            <div className="font-display font-semibold text-[16px]">{PRESET_TEXT[preset].title}</div>
            <p className="text-[14px] text-[var(--muted)] mt-0.5">{PRESET_TEXT[preset].body}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button className={`btn btn-sm ${preset === "drain" ? "btn-danger" : ""}`} disabled={running} onClick={() => onRun(PRESET_TEXT[preset].scenario)}>
              {PRESET_TEXT[preset].agent}
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setPreset(null)} aria-label="Dismiss">
              ×
            </button>
          </div>
        </div>
      )}
      <section className="card p-4 sm:p-6 min-w-0">
        <CardTitle title="New payment" />
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSend) send();
          }}
        >
          <Field label="To">
            <select className="field select" value={dest} onChange={(e) => (setDest(e.target.value), setResult(null))}>
              {payees.map((a) => (
                <option key={a.address} value={a.address}>
                  {a.name ?? short(a.address, 6)}
                  {a.team ? ` · ${a.team}` : ""}
                </option>
              ))}
              <option value={UNKNOWN}>Unknown wallet {short(vault.attacker, 4)} (not on the allowlist)</option>
            </select>
          </Field>

          <div>
            <Field label="Amount (USD)">
              <input
                key={flash}
                className={`field font-mono text-[17px] ${flash ? "animate-pop" : ""}`}
                inputMode="decimal"
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(e) => (setAmount(e.target.value), setResult(null))}
              />
            </Field>
            <div key={`${r.verdict}${r.code}`} className={`mt-2.5 rounded-xl border px-3 py-2.5 flex items-center gap-3 animate-pop ${BOX[tone]}`} aria-live="polite">
              <span className={`badge ${tone === "alert" ? "badge-blocked" : tone === "volt" ? "badge-queued" : "badge-paid"} shrink-0`}>
                {r.verdict}
                {r.code ? ` · ${r.code}` : ""}
              </span>
              <span className={`text-[14px] min-w-0 ${TEXT[tone]}`}>
                {r.verdict === "ALLOW"
                  ? "Will be paid now."
                  : r.verdict === "WAIT"
                    ? `Above ${usd(p.timelock_above_usd, 0)}: will wait ${Math.round(p.timelock_secs / 60)} min before release.`
                    : `${REASON_TEXT[r.reason]}. Nothing will move.`}
              </span>
            </div>
            <div className="text-[12px] text-[var(--subtle)] mt-1.5">
              ≈ {(usdIn / usdcPrice).toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC at ${usdcPrice.toFixed(4)} · <Attribution className="!text-[10px]" />
            </div>
          </div>

          <Field label="Memo">
            <input className="field" value={memo} maxLength={120} onChange={(e) => setMemo(e.target.value)} />
          </Field>

          <button type="submit" className="btn btn-volt btn-lg w-full" disabled={!canSend}>
            {busy && <IconSpinner />}
            {busy ? "Asking the vault…" : "Ask the vault & pay"}
          </button>
          {running && <p className="text-[12.5px] text-[var(--subtle)] -mt-2">The agent is running a scenario; payments resume when it finishes.</p>}
          {!vault.owner_actions && <p className="text-[12.5px] text-[var(--subtle)] -mt-2">Manual payments are available on the local demo only.</p>}

          <div>
            <div className="label mb-2.5">Try a scenario</div>
            <div className="flex flex-wrap gap-2">
              {chips.map((c) => (
                <button key={c.label} type="button" className={`btn btn-sm ${c.danger ? "btn-danger" : ""}`} onClick={c.run} disabled={c.disabled} title={c.title}>
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        </form>
      </section>

      <section className="card p-4 sm:p-6 min-w-0">
        <CardTitle title="What the vault checks" right={<span className="badge badge-queued">syn_vault</span>} />
        <div className="rounded-[18px] border border-[var(--line)] bg-[var(--bg)] p-4 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3.5">
          <Stat k="Allowlist" v={allowlisted ? "yes" : "no"} tone={allowlisted ? "ok" : "alert"} />
          <Stat k="Frozen" v={vault.frozen ? "yes" : "no"} tone={vault.frozen ? "alert" : undefined} />
          <Stat k="Amount" v={usd(r.usdValue, 0)} />
          <Stat k="Today" v={usd(vault.spent_today_usd, 0)} />
          <Stat k="Per tx ≤" v={usd(p.per_tx_limit_usd, 0)} />
          <Stat k="Daily ≤" v={usd(p.daily_limit_usd, 0)} />
          <Stat k="Timelock >" v={usd(p.timelock_above_usd, 0)} />
          <Stat k="USDC (CoinGecko)" v={`$${usdcPrice.toFixed(4)}`} tone={usdcPrice < p.usdc_depeg_floor_usd ? "alert" : undefined} />
          <Stat k="Depeg floor" v={`$${p.usdc_depeg_floor_usd}`} />
        </div>
        <div className="mt-4">
          <CheckList r={r} p={p} />
        </div>

        <div className="mt-4">
          {error && <div className="rounded-[18px] border border-[color-mix(in_srgb,var(--alert)_55%,transparent)] bg-[var(--alert-tint)] p-4 text-[14px] text-[var(--alert-text)]">{error}</div>}
          {result && result.verdict && (
            <div className="grid gap-2">
              <div className="label">On-chain answer · request #{result.request_id}</div>
              <VerdictCard
                verdict={result.verdict}
                code={result.reason_code ?? 0}
                reason={result.reason ?? ""}
                line={
                  result.verdict === "ALLOW"
                    ? `Paid ${usd(result.usd_value)} to ${result.request.payee.length > 30 ? short(result.request.payee, 5) : result.request.payee}.`
                    : result.verdict === "WAIT"
                      ? `Held by the timelock. Cancel it from Overview if you change your mind.`
                      : `${REASON_TEXT[result.reason ?? ""]}. ${usd(result.usd_value)} stayed in the vault.`
                }
                sub={`usd_value = ${usd(result.usd_value)}`}
              />
              {result.explorer && (
                <a className="inline-flex items-center gap-1 text-[13.5px] text-[var(--volt-text)] underline underline-offset-2 w-fit" href={result.explorer} target="_blank" rel="noreferrer">
                  View the transaction on Explorer <IconExternal size={14} />
                </a>
              )}
            </div>
          )}
          {!result && !error && <p className="text-[13px] text-[var(--subtle)]">The preview uses the same rules, in the same order, as the program. The program has the final word.</p>}
        </div>
      </section>
    </div>
  );
}
