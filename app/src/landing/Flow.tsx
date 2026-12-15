import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCalm } from "../motion.tsx";
import type { Live } from "./live.ts";

/**
 * "The vault decides." — one cycle per scenario:
 * rules light up → packet in → chip thinks → settles → packet out → verdict → hold.
 * Everything is derived from one clock (ms into the cycle), driven by requestAnimationFrame
 * and only while the card is on screen.
 */

type Verdict = "ALLOW" | "WAIT" | "BLOCK";

interface Scenario {
  initial: string;
  title: string;
  amount: string;
  verdict: Verdict;
  /** Index into RULES of the rule that decided, if any. */
  rule: number | null;
  tag: string;
  tagAlert?: boolean;
  caption: string;
}

const RULES = ["Allowlist", "$1k / tx", "$3k / day", "24h crash", "Timelock"];

function scenarios(live: Live): Scenario[] {
  const usdc = `USDC $${live.usdc.toFixed(4)}`;
  return [
    { initial: "L", title: "Ledgerly · invoice", amount: "$180", verdict: "ALLOW", rule: null, tag: usdc, caption: "Invoice · on the allowlist · under the limit" },
    { initial: "A", title: "Acme Design · invoice", amount: "$650", verdict: "WAIT", rule: 4, tag: usdc, caption: "Big invoice · above $500 · held by the timelock" },
    { initial: "J", title: "Buy JUP", amount: "$400", verdict: "BLOCK", rule: 3, tag: "JUP −32% 24h", tagAlert: true, caption: "Prompt-injected buy · down 32% today · not one cent moves" },
    { initial: "?", title: "9xQe… · unknown", amount: "$8,900", verdict: "BLOCK", rule: 0, tag: usdc, caption: "Unknown address · not on the allowlist · not one cent moves" },
  ];
}

/* ---------- timeline (ms into a cycle) ---------- */
const T = {
  capOut: 200,
  capIn: 200,
  rule0: 250,
  ruleGap: 110,
  ruleFade: 200,
  inStart: 850,
  inDur: 750,
  think: 1600,
  thinkDur: 900,
  outStart: 2700,
  outDur: 700,
  verdict: 3400,
  shake: 500,
  strike: 260,
  action: 4500,
  hold: 2300,
};
const CYCLE = T.action + T.hold;
const FLICKER = 70;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ramp = (t: number, start: number, dur: number) => clamp((t - start) / dur);
const inOutCubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

/** Horizontal shake: −5 / 4 / −3 / 2 px over 500 ms. */
function shakeX(t: number) {
  const p = (t - T.verdict) / T.shake;
  if (p <= 0 || p >= 1) return 0;
  const keys = [0, -5, 4, -3, 2, 0];
  const f = p * (keys.length - 1);
  const i = Math.floor(f);
  return keys[i] + (keys[i + 1] - keys[i]) * (f - i);
}

/** Deterministic pseudo-random in [0,1). */
const rand = (a: number, b: number) => {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const TONE: Record<Verdict, { stroke: string; text: string; tint: string }> = {
  ALLOW: { stroke: "var(--ok)", text: "var(--ok-text)", tint: "var(--ok-tint)" },
  WAIT: { stroke: "var(--volt)", text: "var(--volt-text)", tint: "var(--volt-tint)" },
  BLOCK: { stroke: "var(--alert)", text: "var(--alert-text)", tint: "var(--alert-tint)" },
};
const OUTCOMES: { v: Verdict; sub: string }[] = [
  { v: "ALLOW", sub: "PAID NOW" },
  { v: "WAIT", sub: "TIMELOCK" },
  { v: "BLOCK", sub: "SYN SAYS NO" },
];

/* ---------- geometry ---------- */
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Layout {
  W: number;
  H: number;
  rules: Box;
  chips: { x: number; w: number }[];
  chipFont: number;
  tag: Box & { inline: boolean };
  agent: Box & { compact: boolean };
  vault: Box;
  dash: string | null;
  input: string;
  outs: string[];
  pills: Box[];
  pillsCompact: boolean;
}

function chipsRow(x0: number, widths: number[], gap: number) {
  let x = x0;
  return widths.map((w) => {
    const c = { x, w };
    x += w + gap;
    return c;
  });
}

const DESKTOP: Layout = (() => {
  const rules = { x: 360, y: 14, w: 380, h: 76 };
  const vault = { x: 420, y: 140, w: 260, h: 170 };
  const cy = vault.y + vault.h / 2;
  const ys = [cy - 70, cy, cy + 70];
  return {
    W: 1100,
    H: 336,
    rules,
    chips: chipsRow(rules.x + 14, [66, 60, 68, 70, 64], 6),
    chipFont: 10.5,
    tag: { x: 160, y: 106, w: 200, h: 44, inline: false },
    agent: { x: 24, y: 168, w: 250, h: 112, compact: false },
    vault,
    dash: `M550 ${rules.y + rules.h} V${vault.y}`,
    input: `M274 232 C 340 232, 352 ${cy}, 420 ${cy}`,
    outs: ys.map((y) => `M680 ${cy} C 760 ${cy}, 760 ${y}, 840 ${y}`),
    pills: ys.map((y) => ({ x: 840, y: y - 28, w: 230, h: 56 })),
    pillsCompact: false,
  };
})();

const MOBILE: Layout = (() => {
  const rules = { x: 10, y: 10, w: 340, h: 70 };
  const vault = { x: 50, y: 284, w: 260, h: 156 };
  const xs = [64, 180, 296];
  return {
    W: 360,
    H: 572,
    rules,
    chips: chipsRow(rules.x + 12, [62, 56, 62, 62, 56], 4),
    chipFont: 9.5,
    tag: { x: 10, y: 92, w: 340, h: 38, inline: true },
    agent: { x: 10, y: 142, w: 340, h: 96, compact: true },
    vault,
    dash: null,
    input: `M180 238 V${vault.y}`,
    outs: xs.map((x) => `M180 ${vault.y + vault.h} C 180 ${vault.y + vault.h + 34}, ${x} ${vault.y + vault.h + 24}, ${x} 504`),
    pills: xs.map((x) => ({ x: x - 54, y: 504, w: 108, h: 64 })),
    pillsCompact: true,
  };
})();

const COLS = 14;
const ROWS = 6;
const CELL = 11;
const GAP = 5;
const GRID_W = COLS * CELL + (COLS - 1) * GAP;

/* ---------- clock ---------- */
function useClock(run: boolean, calm: boolean, n: number) {
  const [now, setNow] = useState(0);
  const elapsed = useRef(0);
  useEffect(() => {
    if (calm || !run) return;
    let raf = 0;
    let last = performance.now();
    const tick = (ts: number) => {
      elapsed.current += Math.max(0, Math.min(ts - last, 100));
      last = ts;
      setNow(elapsed.current % (CYCLE * n));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [run, calm, n]);
  if (calm) return { k: 0, t: T.action };
  return { k: Math.floor(now / CYCLE) % n, t: now % CYCLE };
}

/** Points sampled along each path by arc length, so the packet and the tint agree. */
function useSamples(ds: string[]) {
  const [samples, setSamples] = useState<Record<string, [number, number][]>>({});
  const key = ds.join("|");
  useLayoutEffect(() => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("style", "position:absolute;width:0;height:0;visibility:hidden");
    document.body.appendChild(svg);
    const out: Record<string, [number, number][]> = {};
    for (const d of key.split("|")) {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
      const len = p.getTotalLength();
      out[d] = Array.from({ length: 81 }, (_, i) => {
        const pt = p.getPointAtLength((len * i) / 80);
        return [pt.x, pt.y];
      });
    }
    svg.remove();
    setSamples(out);
  }, [key]);
  return (d: string, p: number): [number, number] | null => {
    const s = samples[d];
    if (!s) return null;
    const f = clamp(p) * (s.length - 1);
    const i = Math.min(Math.floor(f), s.length - 2);
    const r = f - i;
    return [s[i][0] + (s[i + 1][0] - s[i][0]) * r, s[i][1] + (s[i + 1][1] - s[i][1]) * r];
  };
}

/* ---------- component ---------- */
export function Flow({ live }: { live: Live }) {
  const list = scenarios(live);
  const calm = useCalm();
  const root = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSeen(e.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const { k, t } = useClock(seen, calm, list.length);
  const s = list[k];
  // caption: the old one fades out over 200 ms, then the new one fades in
  const capOpacity = calm ? 1 : t < T.capOut ? 1 - t / T.capOut : ramp(t, T.capOut, T.capIn);
  const caption = !calm && t < T.capOut ? list[(k + list.length - 1) % list.length].caption : s.caption;
  const flowing = seen && !calm;

  return (
    <div ref={root} className="relative rounded-[28px] border border-[var(--line)] bg-[var(--bg)] overflow-hidden">
      <div className="absolute inset-0 lp-dots opacity-60 pointer-events-none" aria-hidden="true" />
      <div className="relative">
        <div className="hidden lg:block px-4 pt-6 pb-4">
          <Diagram L={DESKTOP} s={s} t={t} k={k} flowing={flowing} />
        </div>
        <div className="lg:hidden mx-auto max-w-[440px] px-3 pt-4 pb-3">
          <Diagram L={MOBILE} s={s} t={t} k={k} flowing={flowing} />
        </div>
      </div>
      <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-[var(--line)] px-5 sm:px-6 py-3.5 bg-[color-mix(in_srgb,var(--surface)_55%,transparent)]">
        <span className="font-mono uppercase text-[11px] sm:text-[11.5px] tracking-[0.12em] text-[var(--muted)]" style={{ opacity: capOpacity }}>
          {caption}
        </span>
        <span className="font-mono uppercase text-[11px] tracking-[0.12em] text-[var(--subtle)] inline-flex items-center gap-2 shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--volt)]" />
          Same rules as the program
        </span>
      </div>
    </div>
  );
}

function Diagram({ L, s, t, k, flowing }: { L: Layout; s: Scenario; t: number; k: number; flowing: boolean }) {
  const at = useSamples([L.input, ...L.outs]);
  const tone = TONE[s.verdict];
  const outIdx = OUTCOMES.findIndex((o) => o.v === s.verdict);
  const outD = L.outs[outIdx];

  const inP = inOutCubic(ramp(t, T.inStart, T.inDur));
  const outP = inOutCubic(ramp(t, T.outStart, T.outDur));
  const settled = t >= T.think + T.thinkDur;
  const thinking = t >= T.think && !settled;
  const vaultLit = ramp(t, T.think, 150);
  const verdictOn = ramp(t, T.verdict, 220);
  const isBlock = s.verdict === "BLOCK";

  // packet: ink on the way in, verdict colour on the way out
  let packet: { p: [number, number]; color: string; glow: number } | null = null;
  if (t >= T.inStart && t < T.think) {
    const p = at(L.input, inP);
    if (p) packet = { p, color: "var(--ink)", glow: 0.22 };
  } else if (t >= T.outStart) {
    const p = at(outD, outP);
    if (p) packet = { p, color: tone.stroke, glow: t >= T.verdict && isBlock ? 0.35 : 0.22 };
  }

  // the CoinGecko tag pulses once per cycle, as the chip starts thinking
  const pulse = ramp(t, T.think, 600);
  const pulseScale = 1 + 0.045 * Math.sin(Math.PI * pulse);
  const pulseGlow = Math.sin(Math.PI * pulse);

  const { rules, vault, agent, tag } = L;
  const gx = vault.x + (vault.w - GRID_W) / 2;
  const gy = vault.y + (L.pillsCompact ? 18 : 22);
  const flick = Math.floor(t / FLICKER);

  const strikeP = isBlock ? ramp(t, T.verdict, T.strike) : 0;
  const cx = agent.x + 34;
  const cy = agent.compact ? agent.y + 62 : agent.y + 70;
  const textX = agent.x + 62;
  const amountY = agent.compact ? agent.y + 80 : agent.y + 90;
  const amountW = s.amount.length * (agent.compact ? 12.2 : 13.4);

  return (
    <svg viewBox={`0 0 ${L.W} ${L.H}`} className="block w-full h-auto select-none" role="img" aria-label={`${s.title}, ${s.amount}: ${s.verdict}`}>
      {/* rules → vault */}
      {L.dash && <path d={L.dash} className={flowing ? "lp-flowdash" : ""} style={{ stroke: "var(--subtle)", strokeWidth: 1.2, strokeDasharray: "4 6", fill: "none", opacity: 0.8 }} />}

      {/* input path: grey, tinted by the packet as it passes */}
      <path d={L.input} style={{ stroke: "var(--line)", strokeWidth: 2, fill: "none" }} />
      <path d={L.input} pathLength={1} style={{ stroke: "var(--ink)", strokeWidth: 2, fill: "none", strokeDasharray: 1, strokeDashoffset: 1 - inP, opacity: t >= T.inStart ? 0.9 : 0 }} />

      {/* output paths */}
      {L.outs.map((d) => (
        <path key={d} d={d} style={{ stroke: "var(--line)", strokeWidth: 2, fill: "none" }} />
      ))}
      <path d={outD} pathLength={1} style={{ stroke: tone.stroke, strokeWidth: 2, fill: "none", strokeDasharray: 1, strokeDashoffset: 1 - outP, opacity: t >= T.outStart ? 1 : 0 }} />

      {/* OWNER · RULES */}
      <Card b={rules} />
      <Label x={rules.x + 14} y={rules.y + 22} text="OWNER · RULES" />
      {RULES.map((r, i) => {
        const c = L.chips[i];
        const y = rules.y + rules.h - 26 - 12;
        const lit = ramp(t, T.rule0 + i * T.ruleGap, T.ruleFade);
        const decider = s.rule === i ? verdictOn : 0;
        return (
          <g key={r}>
            <rect x={c.x} y={y} width={c.w} height={26} rx={13} style={{ fill: "var(--surface)", stroke: "var(--line)" }} />
            <rect x={c.x + 0.5} y={y + 0.5} width={c.w - 1} height={25} rx={12.5} style={{ fill: "none", stroke: "var(--subtle)" }} opacity={lit * (1 - decider)} />
            <rect x={c.x + 0.5} y={y + 0.5} width={c.w - 1} height={25} rx={12.5} style={{ fill: tone.tint, stroke: tone.stroke }} opacity={decider} />
            <Layered x={c.x + c.w / 2} y={y + 17} size={L.chipFont} text={r} base="var(--subtle)" lit={lit * (1 - decider)} litColor="var(--ink)" extra={decider} extraColor={tone.text} />
          </g>
        );
      })}

      {/* COINGECKO · SIGNED PRICE */}
      <g style={{ transformBox: "fill-box", transformOrigin: "center", transform: `scale(${pulseScale})` }}>
        <Card b={tag} />
        <rect x={tag.x + 0.5} y={tag.y + 0.5} width={tag.w - 1} height={tag.h - 1} rx={11.5} style={{ fill: "none", stroke: "var(--volt)" }} opacity={pulseGlow * 0.9} />
        {tag.inline ? (
          <>
            <Label x={tag.x + 14} y={tag.y + tag.h / 2 + 3.5} text="COINGECKO · SIGNED PRICE" size={9} />
            <text x={tag.x + tag.w - 14} y={tag.y + tag.h / 2 + 4} textAnchor="end" className="font-mono" style={{ fontSize: 11.5, fill: s.tagAlert ? "var(--alert-text)" : "var(--ink)" }}>
              {s.tag}
            </text>
          </>
        ) : (
          <>
            <Label x={tag.x + 12} y={tag.y + 17} text="COINGECKO · SIGNED PRICE" size={9} />
            <text x={tag.x + 12} y={tag.y + 35} className="font-mono" style={{ fontSize: 12.5, fill: s.tagAlert ? "var(--alert-text)" : "var(--ink)" }}>
              {s.tag}
            </text>
          </>
        )}
      </g>

      {/* AI AGENT · ASKS */}
      <Card b={agent} />
      <Label x={agent.x + 16} y={agent.y + 24} text="AI AGENT · ASKS" />
      <g key={`agent${k}`} className="lp-in">
        <circle cx={cx} cy={cy} r={17} style={{ fill: s.initial === "?" ? "var(--alert-tint)" : "var(--surface-2)" }} />
        <text x={cx} y={cy + 4.5} textAnchor="middle" className="font-mono" style={{ fontSize: 12.5, fill: s.initial === "?" ? "var(--alert-text)" : "var(--muted)" }}>
          {s.initial}
        </text>
        <text x={textX} y={agent.compact ? agent.y + 56 : agent.y + 62} style={{ fontSize: 13.5, fill: "var(--ink)" }}>
          {s.title}
        </text>
        <text x={textX} y={amountY} className="font-display" style={{ fontSize: agent.compact ? 22 : 24, fontWeight: 600, letterSpacing: "-0.03em", fill: "var(--ink)" }}>
          {s.amount}
        </text>
        {isBlock && (
          <line
            x1={textX - 4}
            y1={amountY - 4}
            x2={textX + amountW + 4}
            y2={amountY - 11}
            pathLength={1}
            style={{ stroke: "var(--volt)", strokeWidth: 2, strokeLinecap: "round", strokeDasharray: 1, strokeDashoffset: 1 - strikeP }}
          />
        )}
      </g>

      {/* the vault chip, with pins on both edges */}
      {[0, 1].map((side) =>
        Array.from({ length: 9 }, (_, i) => (
          <rect
            key={`${side}-${i}`}
            x={side ? vault.x + vault.w : vault.x - 6}
            y={vault.y + 22 + i * ((vault.h - 44) / 8) - 1}
            width={6}
            height={2}
            rx={1}
            style={{ fill: "var(--line)" }}
          />
        )),
      )}
      <rect x={vault.x} y={vault.y} width={vault.w} height={vault.h} rx={16} style={{ fill: "var(--surface)", stroke: "var(--line)" }} />
      <rect x={vault.x + 0.75} y={vault.y + 0.75} width={vault.w - 1.5} height={vault.h - 1.5} rx={15.25} style={{ fill: "none", stroke: "var(--volt)", strokeWidth: 1.5 }} opacity={vaultLit} />
      {Array.from({ length: COLS * ROWS }, (_, i) => {
        const c = i % COLS;
        const r = Math.floor(i / COLS);
        let fill = "var(--surface-2)";
        if (thinking) {
          if (rand(i, flick) < 0.38) fill = rand(i + 99, flick) < 0.25 ? "var(--volt)" : "var(--muted)";
        } else if (settled && c % 7 === 0) {
          fill = tone.stroke;
        }
        return <rect key={i} x={gx + c * (CELL + GAP)} y={gy + r * (CELL + GAP)} width={CELL} height={CELL} rx={2.5} style={{ fill }} />;
      })}
      <text x={vault.x + vault.w / 2} y={vault.y + vault.h - 18} textAnchor="middle" className="font-mono" style={{ fontSize: 10.5, letterSpacing: "0.14em", fill: "var(--subtle)" }}>
        SYN_VAULT · SOLANA
      </text>

      {/* outcome pills */}
      {OUTCOMES.map((o, i) => {
        const b = L.pills[i];
        const on = i === outIdx ? verdictOn : 0;
        const tn = TONE[o.v];
        const dx = i === outIdx && isBlock ? shakeX(t) : 0;
        const dotX = L.pillsCompact ? b.x + b.w / 2 : b.x + 18;
        const dotY = L.pillsCompact ? b.y + 17 : b.y + b.h / 2;
        return (
          <g key={o.v} style={{ transform: `translateX(${dx}px)` }}>
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={14} style={{ fill: "var(--surface)", stroke: "var(--line)" }} />
            <rect x={b.x + 0.75} y={b.y + 0.75} width={b.w - 1.5} height={b.h - 1.5} rx={13.25} style={{ fill: tn.tint, stroke: tn.stroke, strokeWidth: 1.5 }} opacity={on} />
            <circle cx={dotX} cy={dotY} r={4} style={{ fill: "var(--line)" }} />
            <circle cx={dotX} cy={dotY} r={4} style={{ fill: tn.stroke }} opacity={on} />
            {L.pillsCompact ? (
              <>
                <Layered x={b.x + b.w / 2} y={b.y + 41} size={14} weight={600} display text={o.v} base="var(--muted)" extra={on} extraColor={tn.text} />
                <Layered x={b.x + b.w / 2} y={b.y + 55} size={8} mono text={o.sub} base="var(--subtle)" extra={on} extraColor={tn.text} spacing="0.1em" />
              </>
            ) : (
              <>
                <Layered x={b.x + 34} y={b.y + b.h / 2 + 5.5} anchor="start" size={16} weight={600} display text={o.v} base="var(--muted)" extra={on} extraColor={tn.text} />
                <Layered x={b.x + b.w - 16} y={b.y + b.h / 2 + 3.5} anchor="end" size={9.5} mono text={o.sub} base="var(--subtle)" extra={on} extraColor={tn.text} spacing="0.12em" />
              </>
            )}
          </g>
        );
      })}

      {/* the packet */}
      {packet && (
        <g>
          <circle cx={packet.p[0]} cy={packet.p[1]} r={8} style={{ fill: packet.color }} opacity={packet.glow} />
          <circle cx={packet.p[0]} cy={packet.p[1]} r={3.5} style={{ fill: packet.color }} />
        </g>
      )}
    </svg>
  );
}

function Card({ b }: { b: Box }) {
  return <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={12} style={{ fill: "var(--surface)", stroke: "var(--line)" }} />;
}

function Label({ x, y, text, size = 10 }: { x: number; y: number; text: string; size?: number }) {
  return (
    <text x={x} y={y} className="font-mono" style={{ fontSize: size, letterSpacing: "0.14em", fill: "var(--subtle)" }}>
      {text}
    </text>
  );
}

/** Text with colour layers above the base, cross-faded by opacity. */
function Layered(p: {
  x: number;
  y: number;
  text: string;
  size: number;
  base: string;
  lit?: number;
  litColor?: string;
  extra: number;
  extraColor: string;
  anchor?: "start" | "middle" | "end";
  weight?: number;
  display?: boolean;
  mono?: boolean;
  spacing?: string;
}) {
  const lit = p.lit ?? 0;
  const common = { x: p.x, y: p.y, textAnchor: p.anchor ?? "middle", className: p.display ? "font-display" : p.mono ? "font-mono" : undefined } as const;
  const st = { fontSize: p.size, fontWeight: p.weight, letterSpacing: p.spacing ?? (p.display ? "-0.01em" : undefined) };
  return (
    <>
      <text {...common} style={{ ...st, fill: p.base }} opacity={1 - Math.max(lit, p.extra)}>
        {p.text}
      </text>
      {lit > 0 && (
        <text {...common} style={{ ...st, fill: p.litColor }} opacity={lit}>
          {p.text}
        </text>
      )}
      {p.extra > 0 && (
        <text {...common} style={{ ...st, fill: p.extraColor }} opacity={p.extra}>
          {p.text}
        </text>
      )}
    </>
  );
}
