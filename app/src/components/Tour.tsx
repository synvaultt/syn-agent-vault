import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { SYMBOL } from "../brand.ts";
import { EASE, SPRING } from "../motion.tsx";

/* ── Animated illustrations, one per step (pure SVG/CSS) ─────────────────── */

function Welcome() {
  return (
    <div className="flex flex-col items-center gap-5">
      <span className="tour-symbol w-[92px] h-[92px] text-[var(--ink)] [&>svg]:w-full [&>svg]:h-full" dangerouslySetInnerHTML={{ __html: SYMBOL }} />
      <div className="font-display font-semibold text-[20px] tracking-[-0.02em] tour-fade" style={{ animationDelay: ".7s" }}>
        Agents ask. <span className="text-[var(--volt-text)]">Syn says no.</span>
      </div>
    </div>
  );
}

function Budget() {
  return (
    <div className="flex items-center gap-3 sm:gap-5">
      <div className="tour-card tour-pop" style={{ animationDelay: ".05s" }}>
        <div className="label !text-[9.5px]">AI agent</div>
        <div className="font-display font-semibold text-[15px] mt-1">Claude</div>
        <div className="font-mono text-[11px] text-[var(--subtle)]">pay · buy</div>
      </div>
      <div className="relative w-14 sm:w-20 h-[2px] bg-[var(--line)] overflow-visible">
        <span className="tour-track">
          <span className="tour-packet" />
        </span>
      </div>
      <div className="tour-card tour-pop !border-[color-mix(in_srgb,var(--volt)_55%,transparent)]" style={{ animationDelay: ".25s" }}>
        <div className="label !text-[9.5px]">Syn vault</div>
        <div className="font-mono text-[15px] mt-1">$1,000 / tx</div>
        <div className="font-mono text-[15px]">$3,000 / day</div>
        <div className="font-mono text-[11px] text-[var(--subtle)]">allowlist · timelock</div>
      </div>
    </div>
  );
}

function Prices() {
  const rows = [
    ["USDC", "$0.9997", "+0.01%", false],
    ["SOL", "$56.47", "−2.53%", true],
    ["FUNNY", "$0.00033", "−40.5%", true],
  ] as const;
  return (
    <div className="w-full max-w-[300px]">
      <div className="tour-card !p-0 overflow-hidden">
        {rows.map(([s, p, c, down], i) => (
          <div key={s} className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--line)] last:border-0 tour-slide" style={{ animationDelay: `${0.1 + i * 0.18}s` }}>
            <span className="font-display font-semibold text-[14px]">{s}</span>
            <span className="font-mono text-[13px]">{p}</span>
            <span className={`font-mono text-[12px] ${down ? "text-[var(--alert-text)]" : "text-[var(--ok-text)]"}`}>{c}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between mt-3">
        <span className="label !text-[9.5px]">Data by CoinGecko API</span>
        <span className="tour-stamp badge badge-queued">ed25519 signed</span>
      </div>
    </div>
  );
}

function Decide() {
  return (
    <div className="flex flex-col items-center gap-4 w-full">
      <div className="tour-card w-full max-w-[300px] flex items-center justify-between">
        <span className="text-[14px]">Pay 8,995 USDC → 2mM9…bd</span>
      </div>
      <div className="flex flex-wrap justify-center gap-2 max-w-[320px]">
        <span className="tour-pop badge badge-paid" style={{ animationDelay: ".15s" }}>
          ALLOW · 0
        </span>
        <span className="tour-pop badge badge-queued" style={{ animationDelay: ".45s" }}>
          WAIT · 9 TIMELOCK
        </span>
        <span className="tour-pop badge badge-blocked" style={{ animationDelay: ".75s" }}>
          BLOCK · 3 NOT_ALLOWLISTED
        </span>
      </div>
      <div className="font-mono text-[11px] text-[var(--subtle)]">frozen → depeg → allowlist → per-tx → daily → crash → timelock</div>
    </div>
  );
}

function Scenarios() {
  const b = ["Run agent", "Inject prompt", "Crash", "Depeg"];
  return (
    <div className="flex flex-wrap justify-center gap-2 max-w-[330px]">
      {b.map((x, i) => (
        <span key={x} className={`btn btn-sm tour-press ${i === 1 ? "btn-danger" : ""}`} style={{ animationDelay: `${i * 0.6}s` }}>
          {x}
        </span>
      ))}
    </div>
  );
}

function OnChain() {
  return (
    <div className="flex items-end gap-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="tour-block" style={{ animationDelay: `${i * 0.22}s` }}>
          <div className={`h-1.5 w-8 rounded-full ${i === 2 ? "bg-[var(--alert)]" : i === 3 ? "bg-[var(--volt)]" : "bg-[var(--ok)]"}`} />
          <div className="font-mono text-[10px] text-[var(--subtle)] mt-2">slot</div>
          <div className="font-mono text-[11px]">{(41_250 + i * 3).toLocaleString("en-US")}</div>
        </div>
      ))}
    </div>
  );
}

const STEPS: { kicker: string; title: string; body: ReactNode; art: ReactNode; cta?: string }[] = [
  {
    kicker: "Welcome",
    title: "The vault that says no to your AI agent.",
    body: "Give an AI agent a USDC budget on Solana. An on-chain program checks every request before a cent moves.",
    art: <Welcome />,
    cta: "Show me",
  },
  {
    kicker: "1 · The budget",
    title: "Your agent gets limits, not keys.",
    body: "The vault holds the funds. The agent can only ask: pay an allowlisted vendor or buy a token, inside per-transaction and daily limits in USD.",
    art: <Budget />,
  },
  {
    kicker: "2 · Live prices",
    title: "Every request is priced by CoinGecko.",
    body: "The Syn oracle reads live CoinGecko prices, signs them, and the signature rides in the same Solana transaction as the request.",
    art: <Prices />,
  },
  {
    kicker: "3 · The verdict",
    title: "ALLOW, WAIT or BLOCK. With a reason code.",
    body: "The syn_vault program checks the rules in order. Big payments wait for a timelock the owner can cancel. Everything else either fits or is refused.",
    art: <Decide />,
  },
  {
    kicker: "4 · Try to break it",
    title: "Run the agent, then attack it.",
    body: "Use the buttons at the top: a normal payday, a prompt-injected invoice, a buy into a real crash, and a USDC depeg (simulated, clearly labeled).",
    art: <Scenarios />,
  },
  {
    kicker: "5 · On the record",
    title: "Refusals land on-chain too.",
    body: "A BLOCK does not revert: the program records the decision as an event and moves nothing. Click any decision to see the memo, the prices and the transaction.",
    art: <OnChain />,
    cta: "Open the vault",
  },
];

export function Tour({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <AnimatePresence>{open && <TourModal key="tour" onClose={onClose} />}</AnimatePresence>;
}

function TourModal({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const touch = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    box.current?.focus();
  }, []);

  const go = (n: number) => {
    if (n < 0) return;
    if (n >= STEPS.length) return onClose();
    setDir(n > i ? 1 : -1);
    setI(n);
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(i + 1);
      else if (e.key === "ArrowLeft") go(i - 1);
      else if (e.key === "Escape") onClose();
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });

  const s = STEPS[i];
  const last = i === STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <motion.div className="absolute inset-0 bg-black/60 backdrop-blur-[8px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} onClick={onClose} />
      <motion.div
        ref={box}
        initial={{ opacity: 0, y: 16, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.2, ease: EASE } }}
        transition={SPRING}
        tabIndex={-1}
        className="relative w-full max-w-[560px] max-h-[94dvh] overflow-y-auto rounded-[26px] border border-[var(--line)] bg-[var(--surface)] shadow-[0_40px_100px_-30px_rgba(0,0,0,.7)] outline-none"
        onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touch.current == null) return;
          const dx = e.changedTouches[0].clientX - touch.current;
          touch.current = null;
          if (Math.abs(dx) > 45) go(i + (dx < 0 ? 1 : -1));
        }}
      >
        <div className="h-[3px] bg-[var(--surface-2)] rounded-t-[26px] overflow-hidden">
          <motion.div className="h-full w-full origin-left bg-[var(--volt)]" initial={false} animate={{ scaleX: (i + 1) / STEPS.length }} transition={{ duration: 0.4, ease: EASE }} />
        </div>
        <div className="p-5 sm:p-7">
          <div className="flex items-center justify-between">
            <span className="label !text-[var(--volt-text)]">{s.kicker}</span>
            <button className="text-[14px] text-[var(--subtle)] hover:text-[var(--ink)]" onClick={onClose}>
              Skip
            </button>
          </div>

          <div key={`art${i}`} className="tour-stage mt-4 rounded-[18px] border border-[var(--line)] h-[200px] sm:h-[230px] grid place-items-center px-4 overflow-hidden">
            {s.art}
          </div>

          <div key={`txt${i}`} className={dir > 0 ? "animate-step-next" : "animate-step-prev"}>
            <h2 id="tour-title" className="font-display font-semibold text-[22px] sm:text-[25px] tracking-[-0.03em] leading-tight mt-5">
              {s.title}
            </h2>
            <p className="text-[15px] text-[var(--muted)] leading-relaxed mt-2">{s.body}</p>
          </div>

          <div className="flex flex-wrap items-center justify-between mt-6 gap-3">
            <div className="flex items-center gap-1.5" role="tablist" aria-label="Tour steps">
              {STEPS.map((_, n) => (
                <button
                  key={n}
                  role="tab"
                  aria-selected={n === i}
                  aria-label={`Step ${n + 1}`}
                  onClick={() => go(n)}
                  className={`w-2 h-2 rounded-full transition-[transform,background-color] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] ${n === i ? "scale-[1.4] bg-[var(--volt)]" : "bg-[var(--line)] hover:bg-[var(--subtle)]"}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
              {last && (
                <a className="btn btn-ghost btn-sm" href="/docs/">
                  Learn more
                </a>
              )}
              {i > 0 && (
                <button className="btn btn-ghost btn-sm" onClick={() => go(i - 1)}>
                  Back
                </button>
              )}
              <button className="btn btn-volt" onClick={() => go(i + 1)} autoFocus>
                {s.cta ?? (last ? "Done" : "Next")}
              </button>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
