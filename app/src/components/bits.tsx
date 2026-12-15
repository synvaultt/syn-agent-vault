import { useEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { EASE, SPRING, STAGGER, useCalm } from "../motion.tsx";
import type { Decision } from "../types.ts";
import { SYMBOL } from "../brand.ts";
import { ago, displayTarget, initials, usd } from "../lib.ts";

const CHIP: Record<string, string> = {
  ALLOW: "badge-paid",
  WAIT: "badge-queued",
  BLOCK: "badge-blocked",
  CANCELLED: "badge-cancelled",
  ERROR: "badge-blocked",
};

export function VerdictChip({ verdict, code, reason, className = "" }: { verdict: string; code?: number; reason?: string; className?: string }) {
  return (
    <span className={`badge ${CHIP[verdict] ?? "badge-cancelled"} shrink-0 ${className}`}>
      <span className="font-semibold">{verdict}</span>
      {code != null && (
        <span className="opacity-80">
          · {code}
          {reason ? ` ${reason}` : ""}
        </span>
      )}
    </span>
  );
}

export function Attribution({ className = "" }: { className?: string }) {
  return (
    <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className={`label whitespace-nowrap hover:text-[var(--volt-text)] transition-colors ${className}`}>
      Data by CoinGecko API
    </a>
  );
}

export function Symbol({ className = "" }: { className?: string }) {
  return <span className={`inline-block text-[var(--ink)] [&>svg]:w-full [&>svg]:h-full ${className}`} dangerouslySetInnerHTML={{ __html: SYMBOL }} />;
}

export function CardTitle({ title, right, kicker }: { title: ReactNode; right?: ReactNode; kicker?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 mb-4 min-w-0">
      <div className="min-w-0">
        {kicker && <div className="label mb-1">{kicker}</div>}
        <h2 className="font-display font-semibold text-[19px] sm:text-[21px] tracking-[-0.025em] leading-tight">{title}</h2>
      </div>
      {right}
    </div>
  );
}

export function Avatar({ name, tone = "plain" }: { name: string; tone?: "plain" | "alert" | "volt" }) {
  const bg = tone === "alert" ? "bg-[var(--alert-tint)] text-[var(--alert-text)]" : tone === "volt" ? "bg-[var(--volt-tint)] text-[var(--volt-text)]" : "bg-[var(--surface-2)] text-[var(--muted)]";
  return <span className={`grid place-items-center w-10 h-10 rounded-full shrink-0 font-mono text-[13px] font-medium ${bg}`}>{initials(name)}</span>;
}

export function Amount({ value, struck, className = "" }: { value: number; struck?: boolean; className?: string }) {
  return <span className={`${className.includes("font-display") ? "" : "font-mono"} tabular-nums whitespace-nowrap ${struck ? "strike" : ""} ${className}`}>{usd(value)}</span>;
}

/** One row in "Recent decisions" / Agent feed. */
export function DecisionRow({ d, onOpen, fresh }: { d: Decision; onOpen: (d: Decision) => void; fresh?: boolean }) {
  const calm = useCalm();
  const a = d.action;
  const verdictLabel = d.cancelled ? "CANCELLED" : d.verdict;
  const tone = d.verdict === "BLOCK" || d.verdict === "ERROR" ? "alert" : d.verdict === "WAIT" ? "volt" : "plain";
  return (
    <button
      onClick={() => onOpen(d)}
      className="row-btn relative w-full text-left flex items-center gap-3 sm:gap-3.5 px-2 sm:px-3 py-3 rounded-2xl min-w-0"
    >
      {fresh && !calm && (
        <motion.span
          className="absolute inset-0 rounded-2xl bg-[var(--volt-tint)] pointer-events-none"
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 1.4, ease: EASE, delay: 0.3 }}
        />
      )}
      <Avatar name={d.target} tone={tone} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 min-w-0">
          <span className="text-[15px] font-medium truncate">{displayTarget(d.target)}</span>
          {a.actor === "guard-check" && <span className="label !text-[9.5px] shrink-0 hidden sm:inline">direct test</span>}
          {a.actor === "manual" && <span className="label !text-[9.5px] shrink-0 hidden sm:inline">manual</span>}
          {d.repeats.length > 0 && (
            <span className="font-mono text-[11px] px-1.5 rounded-md bg-[var(--surface-2)] text-[var(--subtle)] shrink-0" title={`Same request and verdict ${d.repeats.length + 1} times`}>
              ×{d.repeats.length + 1}
            </span>
          )}
          {a.simulated && <span className="label !text-[9.5px] !text-[var(--alert-text)] shrink-0">simulated</span>}
        </span>
        <span className="block text-[13px] text-[var(--subtle)] truncate mt-0.5">
          {d.subtitle} · {ago(d.at)}
        </span>
      </span>
      <span className="flex flex-col sm:flex-row items-end sm:items-center gap-1 sm:gap-3 shrink-0">
        <VerdictChip verdict={verdictLabel} code={d.cancelled || d.verdict === "ERROR" ? undefined : a.reason_code} reason={undefined} />
        <Amount value={d.amount} struck={d.verdict === "BLOCK"} className="text-[14px] sm:text-[15px] sm:min-w-[84px] text-right" />
      </span>
    </button>
  );
}

/**
 * A list of decisions: the first render staggers in; later, new decisions slide in at the top
 * and the rest move down smoothly (layout animation, transform only).
 */
export function DecisionList({ items, onOpen, fresh }: { items: Decision[]; onOpen: (d: Decision) => void; fresh: Set<string> }) {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);
  const calm = useCalm();
  const isFirst = !mounted.current;
  return (
    <div className="-mx-2 sm:-mx-3">
      <AnimatePresence initial={!calm} mode="popLayout">
        {items.map((d, k) => (
          <motion.div
            key={d.key}
            layout="position"
            className="border-t border-[var(--line)] first:border-t-0"
            initial={isFirst ? { opacity: 0, y: 16 } : { opacity: 0, y: -18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.2 } }}
            transition={isFirst ? { duration: 0.45, ease: EASE, delay: Math.min(k, 8) * STAGGER } : SPRING}
          >
            <DecisionRow d={d} onOpen={onOpen} fresh={fresh.has(d.key)} />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** Minimal, safe renderer for the agent's markdown memo (## headings, **bold**, `code`, - bullets). */
export function Memo({ text }: { text: string }) {
  const inline = (s: string, key: number) => {
    const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
    return (
      <span key={key}>
        {parts.map((p, i) =>
          p.startsWith("**") ? (
            <strong key={i} className="text-[var(--ink)] font-semibold">
              {p.slice(2, -2)}
            </strong>
          ) : p.startsWith("`") ? (
            <code key={i} className={`font-mono text-[0.86em] rounded px-1 break-all ${/coingecko|\/simple|\/coins|\/onchain/i.test(p) ? "bg-[var(--volt-tint)] text-[var(--volt-text)]" : "bg-[var(--surface-2)] border border-[var(--line)]"}`}>
              {p.slice(1, -1)}
            </code>
          ) : (
            <span key={i} className="[overflow-wrap:anywhere]">
              {p}
            </span>
          ),
        )}
      </span>
    );
  };
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  const flush = () => {
    if (list.length)
      blocks.push(
        <ul key={`u${blocks.length}`} className="list-disc pl-5 space-y-1 my-1.5">
          {list}
        </ul>,
      );
    list = [];
  };
  text.split("\n").forEach((raw, i) => {
    const line = raw.trimEnd();
    if (/^\s*[-*] /.test(line)) {
      list.push(<li key={i}>{inline(line.replace(/^\s*[-*] /, ""), i)}</li>);
      return;
    }
    flush();
    if (!line.trim()) return;
    if (line.startsWith("#")) {
      blocks.push(
        <div key={i} className="font-display font-semibold text-[15px] text-[var(--ink)] mt-1 mb-1.5">
          {line.replace(/^#+\s*/, "")}
        </div>,
      );
    } else {
      blocks.push(
        <p key={i} className="my-1.5">
          {inline(line, i)}
        </p>,
      );
    }
  });
  flush();
  return <div className="text-[13.5px] leading-relaxed text-[var(--muted)] min-w-0 [overflow-wrap:anywhere]">{blocks}</div>;
}

export function KV({ k, children, tone }: { k: string; children: ReactNode; tone?: "alert" | "ok" | "volt" }) {
  const c = tone === "alert" ? "text-[var(--alert-text)]" : tone === "ok" ? "text-[var(--ok-text)]" : tone === "volt" ? "text-[var(--volt-text)]" : "text-[var(--ink)]";
  return (
    <div className="flex items-start justify-between gap-4 py-3 border-b border-[var(--line)] last:border-0 min-w-0">
      <span className="text-[14px] text-[var(--subtle)] shrink-0">{k}</span>
      <span className={`text-[14px] text-right min-w-0 [overflow-wrap:anywhere] ${c}`}>{children}</span>
    </div>
  );
}
