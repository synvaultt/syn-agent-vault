import type { VaultView } from "../types.ts";
import { REASON_TEXT, usd } from "../lib.ts";
import { IconCheck, IconClose } from "../icons.tsx";
import { Symbol } from "./bits.tsx";

export type Kind = "pay" | "buy";
export interface Inputs {
  kind: Kind;
  amount: number; // USDC
  drop: number; // 24h change, % (negative = down)
  usdc: number;
  allowlisted: boolean;
  frozen: boolean;
  spent: number;
}
export type Evaluation = ReturnType<typeof evaluate>;

/** Mirrors `evaluate()` in programs/syn_vault/src/lib.rs, in the same order. */
export function evaluate(p: VaultView["policy"], x: Inputs) {
  const usdValue = Math.round(x.amount * x.usdc * 100) / 100;
  const checks: { code: number; reason: string; label: string; fail: boolean; skip?: boolean }[] = [
    { code: 1, reason: "FROZEN", label: "Vault not frozen", fail: x.frozen },
    { code: 2, reason: "DEPEG", label: `USDC ≥ $${p.usdc_depeg_floor_usd}`, fail: x.usdc < p.usdc_depeg_floor_usd },
    { code: 3, reason: "NOT_ALLOWLISTED", label: "Destination on the allowlist", fail: !x.allowlisted },
    { code: 4, reason: "OVER_TX_LIMIT", label: `≤ ${usd(p.per_tx_limit_usd, 0)} per transaction`, fail: usdValue > p.per_tx_limit_usd },
    { code: 5, reason: "OVER_DAILY", label: `Today + this ≤ ${usd(p.daily_limit_usd, 0)}`, fail: x.spent + usdValue > p.daily_limit_usd },
    { code: 6, reason: "FALLING_KNIFE", label: `Buy: 24h drop ≤ ${p.max_24h_drop_pct_for_buys}%`, fail: x.kind === "buy" && x.drop < -p.max_24h_drop_pct_for_buys, skip: x.kind !== "buy" },
  ];
  const failed = checks.find((c) => c.fail);
  if (failed) return { usdValue, checks, stopAt: failed.code, verdict: "BLOCK" as const, code: failed.code, reason: failed.reason };
  if (usdValue > p.timelock_above_usd) return { usdValue, checks, stopAt: 99, verdict: "WAIT" as const, code: 9, reason: "TIMELOCK" };
  return { usdValue, checks, stopAt: 99, verdict: "ALLOW" as const, code: 0, reason: "OK" };
}

export const toneOf = (v: string) => (v === "BLOCK" || v === "ERROR" ? "alert" : v === "WAIT" ? "volt" : "ok");
export const BOX = {
  alert: "border-[color-mix(in_srgb,var(--alert)_55%,transparent)] bg-[var(--alert-tint)]",
  volt: "border-[color-mix(in_srgb,var(--volt)_55%,transparent)] bg-[var(--volt-tint)]",
  ok: "border-[color-mix(in_srgb,var(--ok)_55%,transparent)] bg-[var(--ok-tint)]",
};
export const TEXT = { alert: "text-[var(--alert-text)]", volt: "text-[var(--volt-text)]", ok: "text-[var(--ok-text)]" };

/** Large verdict card (simulator result / real on-chain answer). */
export function VerdictCard({ verdict, code, reason, line, sub }: { verdict: string; code: number; reason: string; line: string; sub?: string }) {
  const tone = toneOf(verdict);
  return (
    <div key={`${verdict}${code}${line}`} className={`rounded-[20px] border p-5 flex items-center gap-4 animate-pop min-w-0 ${BOX[tone]}`}>
      <Symbol className={`w-10 h-10 shrink-0 ${verdict === "BLOCK" ? "animate-shake" : ""}`} />
      <div className="min-w-0">
        <div className={`font-display font-semibold text-[26px] tracking-[-0.03em] leading-none ${TEXT[tone]}`}>
          {verdict}
          {verdict === "BLOCK" && <span className="text-[20px]"> · Syn says no.</span>}
        </div>
        <div className="text-[14.5px] mt-1.5">{line}</div>
        <div className="font-mono text-[11.5px] text-[var(--subtle)] mt-1.5 [overflow-wrap:anywhere]">
          reason_code = {code} {reason}
          {sub ? ` · ${sub}` : ""}
        </div>
      </div>
    </div>
  );
}

export function verdictLine(r: Evaluation, p: VaultView["policy"]) {
  if (r.verdict === "BLOCK") return `${REASON_TEXT[r.reason]}. Nothing moves.`;
  if (r.verdict === "WAIT") return `Above ${usd(p.timelock_above_usd, 0)}: held ${Math.round(p.timelock_secs / 60)} min before release; the owner can cancel.`;
  return `Inside the policy. ${usd(r.usdValue)} is paid now.`;
}

/** The ordered list of checks, showing where evaluation stops. */
export function CheckList({ r, p }: { r: Evaluation; p: VaultView["policy"] }) {
  return (
    <ol className="rounded-[20px] border border-[var(--line)] divide-y divide-[var(--line)] overflow-hidden">
      {r.checks.map((c) => {
        const state = c.skip ? "skip" : c.code < r.stopAt ? "pass" : c.code === r.stopAt ? "fail" : "unreached";
        return (
          <li key={c.code} className={`flex items-center gap-3 px-4 py-2.5 text-[13.5px] transition-colors ${state === "fail" ? "bg-[var(--alert-tint)]" : ""}`}>
            <span
              className={`grid place-items-center w-5 h-5 rounded-full shrink-0 ${
                state === "pass" ? "bg-[var(--ok-tint)] text-[var(--ok-text)]" : state === "fail" ? "bg-[var(--alert)] text-white" : "bg-[var(--surface-2)] text-[var(--subtle)]"
              }`}
            >
              {state === "pass" ? <IconCheck size={13} /> : state === "fail" ? <IconClose size={12} /> : <span className="w-1 h-1 rounded-full bg-current" />}
            </span>
            <span className={`flex-1 min-w-0 ${state === "unreached" || state === "skip" ? "text-[var(--subtle)]" : ""}`}>{c.label}</span>
            <span className="font-mono text-[11px] text-[var(--subtle)] shrink-0">{state === "skip" ? "pay: n/a" : c.code}</span>
          </li>
        );
      })}
      <li className={`flex items-center gap-3 px-4 py-2.5 text-[13.5px] ${r.verdict === "WAIT" ? "bg-[var(--volt-tint)]" : ""}`}>
        <span className={`grid place-items-center w-5 h-5 rounded-full shrink-0 ${r.verdict === "WAIT" ? "bg-[var(--volt)] text-[#14170F]" : "bg-[var(--surface-2)] text-[var(--subtle)]"}`}>
          <span className="w-1 h-1 rounded-full bg-current" />
        </span>
        <span className="flex-1">Over {usd(p.timelock_above_usd, 0)} → WAIT (timelock)</span>
        <span className="font-mono text-[11px] text-[var(--subtle)]">9</span>
      </li>
    </ol>
  );
}
