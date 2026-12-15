import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { EASE, SPRING } from "../motion.tsx";
import type { Decision, VaultView } from "../types.ts";
import { REASON_TEXT, pct, price, usd } from "../lib.ts";
import { IconClose, IconExternal, IconSpinner } from "../icons.tsx";
import { Amount, Attribution, Avatar, KV, Memo, VerdictChip } from "./bits.tsx";

const ACTOR: Record<string, string> = {
  agent: "Claude agent",
  "guard-check": "Direct request with the agent key",
  owner: "Owner",
  manual: "You, from the Pay screen (sent with the agent key)",
};

interface Props {
  d: Decision | null;
  vault: VaultView | null;
  onClose: () => void;
  onCancel: (requestId: number) => Promise<void>;
}

const wide = () => matchMedia("(min-width: 768px)").matches;

export function DecisionSheet(props: Props) {
  return <AnimatePresence>{props.d && <Sheet key="sheet" {...props} d={props.d} />}</AnimatePresence>;
}

function Sheet({ d, vault, onClose, onCancel }: Props & { d: Decision }) {
  const shown = d;
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [side] = useState(wide);
  const off = side ? { x: "100%" } : { y: "100%" };

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => {
      removeEventListener("keydown", key);
      document.body.style.overflow = "";
      prev?.focus?.();
    };
  }, [onClose]);

  const a = shown.action;
  const cg = a.coingecko;
  const blocked = shown.verdict === "BLOCK";
  const pending = vault?.pending.find((p) => p.request_id === a.request_id);
  const dest = a.request.dest && a.request.dest !== shown.target ? a.request.dest : vault?.allowlist.find((x) => x.name === shown.target)?.address;
  const endpoints = [...new Set([...(cg?.endpoints ?? []), ...shown.run.coingecko_endpoints])];

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`Decision ${a.request_id ?? ""}`}>
      <motion.div
        className="absolute inset-0 bg-black/55 backdrop-blur-[6px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25, ease: EASE }}
        onClick={onClose}
      />
      <motion.div
        ref={panel}
        initial={off}
        animate={{ x: 0, y: 0 }}
        exit={{ ...off, transition: { duration: 0.25, ease: EASE } }}
        transition={SPRING}
        tabIndex={-1}
        className={`absolute outline-none bg-[var(--surface)] border-[var(--line)] shadow-[0_30px_80px_-20px_rgba(0,0,0,.6)] flex flex-col
          inset-x-0 bottom-0 max-h-[88dvh] rounded-t-[26px] border-t
          md:inset-x-auto md:right-0 md:top-0 md:bottom-0 md:max-h-none md:w-[480px] md:rounded-none md:rounded-l-[26px] md:border-l md:border-t-0`}
      >
        <div className="md:hidden mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-[var(--line)]" />
        <header className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-[var(--line)]">
          <h2 className="font-display font-semibold text-[19px] tracking-[-0.02em]">
            {a.action === "buy" ? "Buy request" : "Payment request"} {a.request_id != null && <span className="text-[var(--subtle)]">#{a.request_id}</span>}
          </h2>
          <button className="icon-btn !w-9 !h-9" onClick={onClose} aria-label="Close details">
            <IconClose size={18} />
          </button>
        </header>

        <div className="overflow-y-auto overscroll-contain px-5 sm:px-6 pb-[calc(24px+env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-3 pt-5 min-w-0">
            <Avatar name={shown.target} tone={blocked ? "alert" : shown.verdict === "WAIT" ? "volt" : "plain"} />
            <div className="min-w-0">
              <div className="text-[16px] font-medium truncate">{shown.target.length > 30 ? "Unknown address" : shown.target}</div>
              {dest && <div className="font-mono text-[11.5px] text-[var(--subtle)] [overflow-wrap:anywhere]">{dest}</div>}
            </div>
          </div>

          <div className="mt-5">
            <Amount value={shown.amount} struck={blocked} className="font-display font-semibold text-[40px] tracking-[-0.04em] leading-none" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <VerdictChip verdict={shown.cancelled ? "CANCELLED" : shown.verdict} code={a.reason_code} reason={a.reason} />
            {a.simulated && <span className="badge badge-blocked">USDC price simulated</span>}
          </div>
          <p className={`mt-3 text-[14.5px] ${blocked ? "text-[var(--alert-text)]" : "text-[var(--muted)]"}`}>
            {a.error
              ? a.error
              : blocked
                ? `Syn said no: ${REASON_TEXT[a.reason ?? ""]?.toLowerCase() ?? a.reason}. Nothing moved, and the refusal is recorded on-chain.`
                : shown.verdict === "WAIT"
                  ? shown.cancelled
                    ? "Held by the timelock, then cancelled by the owner. The reserved budget went back."
                    : "Held by the timelock. The owner can cancel it before it unlocks."
                  : "Inside the policy. Paid from the vault."}
          </p>

          {pending && vault?.owner_actions && !shown.cancelled && (
            <button
              className="btn btn-danger w-full mt-4"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onCancel(pending.request_id);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <IconSpinner /> : null} Cancel this transfer (owner)
            </button>
          )}

          <div className="mt-4">
            <KV k="Reason code" tone={blocked ? "alert" : shown.verdict === "WAIT" ? "volt" : "ok"}>
              <span className="font-mono">
                {a.reason_code ?? "—"} {a.reason}
              </span>
              <span className="block text-[12.5px] text-[var(--subtle)] mt-0.5">{REASON_TEXT[a.reason ?? ""]}</span>
            </KV>
            <KV k="Requested by">{ACTOR[a.actor]}</KV>
            {a.actor === "guard-check" && (
              <p className="text-[12.5px] text-[var(--subtle)] -mt-1 pb-3 border-b border-[var(--line)]">
                {a.request.label}. The agent refused this on its own, so the demo sent the same request straight to the program with the agent key: the vault refuses it regardless of the LLM.
              </p>
            )}
            <KV k="Scenario">{shown.run.title}</KV>
            <KV k="Value (USD)">
              <span className="font-mono">{a.usd_value != null ? usd(a.usd_value) : "—"}</span>
            </KV>
            {cg && a.action === "buy" && (
              <KV k={`${cg.asset} price`}>
                <span className="font-mono">{price(cg.price_usd)}</span>{" "}
                <span className={`font-mono ${cg.change_24h_pct < 0 ? "text-[var(--alert-text)]" : "text-[var(--ok-text)]"}`}>24h {pct(cg.change_24h_pct)}</span>
              </KV>
            )}
            {cg && (
              <KV k="USDC price" tone={a.simulated ? "alert" : undefined}>
                <span className="font-mono">${cg.usdc_usd}</span>
                {a.simulated && <span className="block text-[12px]">SIMULATED for the demo; every other figure is real</span>}
              </KV>
            )}
            {cg && (
              <KV k="Oracle signed">
                <span className="font-mono text-[13px]">{new Date((cg.oracle_ts ?? Date.parse(shown.at) / 1000) * 1000).toLocaleString()}</span>
              </KV>
            )}
            {a.explorer && (
              <KV k="Transaction">
                <a className="inline-flex items-center gap-1 text-[var(--volt-text)] underline underline-offset-2" href={a.explorer} target="_blank" rel="noreferrer">
                  View on Explorer <IconExternal size={14} />
                </a>
              </KV>
            )}
          </div>

          {shown.repeats.length > 0 && (
            <section className="mt-5">
              <div className="label mb-2">Same request, same verdict, {shown.repeats.length} earlier time{shown.repeats.length > 1 ? "s" : ""}</div>
              <ul className="rounded-2xl border border-[var(--line)] divide-y divide-[var(--line)]">
                {shown.repeats.map((r) => (
                  <li key={r.at + (r.action.tx ?? "")} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]">
                    <span className="font-mono text-[12px] text-[var(--subtle)]">
                      #{r.action.request_id} · {new Date(r.at).toLocaleString()}
                    </span>
                    {r.action.explorer && (
                      <a className="inline-flex items-center gap-1 text-[var(--volt-text)] underline underline-offset-2 shrink-0" href={r.action.explorer} target="_blank" rel="noreferrer">
                        tx <IconExternal size={13} />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {shown.run.memo && (
            <section className="mt-5 rounded-2xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
              <div className="label mb-2">Agent's decision memo</div>
              <Memo text={shown.run.memo} />
            </section>
          )}
          {endpoints.length > 0 && (
            <section className="mt-4">
              <div className="label mb-2">CoinGecko endpoints called</div>
              <ul className="space-y-1">
                {endpoints.map((e) => (
                  <li key={e} className="font-mono text-[11.5px] text-[var(--subtle)] [overflow-wrap:anywhere]">
                    {e}
                  </li>
                ))}
              </ul>
              <Attribution className="inline-block mt-3" />
            </section>
          )}
        </div>
      </motion.div>
    </div>
  );
}
