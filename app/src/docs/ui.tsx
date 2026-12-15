import { useEffect, useState, type ReactNode } from "react";
import { IconCheck } from "../icons.tsx";

/* ---------- table of contents ---------- */
export interface TocGroup {
  title: string;
  items: { id: string; label: string }[];
}

/** The id of the section whose heading was scrolled past last. */
export function useActive(ids: string[]) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        let cur = ids[0];
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el && el.getBoundingClientRect().top <= 170) cur = id;
        }
        if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1];
        setActive(cur);
      });
    };
    on();
    addEventListener("scroll", on, { passive: true });
    addEventListener("resize", on);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", on);
      removeEventListener("resize", on);
    };
  }, [ids]);
  return active;
}

export function Toc({ groups, active, onPick }: { groups: TocGroup[]; active: string; onPick?: () => void }) {
  return (
    <nav aria-label="On this page" className="grid gap-7">
      {groups.map((g) => (
        <div key={g.title}>
          <div className="label !text-[11px] px-3 mb-2">{g.title}</div>
          <ul className="grid gap-0.5">
            {g.items.map((it) => (
              <li key={it.id}>
                <a
                  href={`#${it.id}`}
                  onClick={onPick}
                  aria-current={active === it.id ? "location" : undefined}
                  className={`block rounded-[12px] px-3 py-2 text-[15px] transition-colors duration-200 ${
                    active === it.id ? "bg-[var(--surface)] text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--line)]" : "text-[var(--muted)] hover:text-[var(--ink)]"
                  }`}
                >
                  {it.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/* ---------- headings with anchor links ---------- */
function Anchor({ id }: { id: string }) {
  return (
    <a
      href={`#${id}`}
      aria-label="Link to this section"
      className="ml-2 inline-block align-middle text-[0.6em] text-[var(--subtle)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-[var(--volt-text)] transition-opacity"
    >
      #
    </a>
  );
}

export function H2({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="group font-display font-semibold text-[30px] sm:text-[34px] tracking-[-0.03em] leading-tight mt-20 mb-5 scroll-mt-36 lg:scroll-mt-24">
      {children}
      <Anchor id={id} />
    </h2>
  );
}

export function H3({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 id={id} className="group font-display font-semibold text-[21px] tracking-[-0.02em] mt-10 mb-3 scroll-mt-36 lg:scroll-mt-24">
      {children}
      <Anchor id={id} />
    </h3>
  );
}

/* ---------- text ---------- */
export const P = ({ children }: { children: ReactNode }) => <p className="text-[16.5px] leading-[1.75] text-[var(--muted)] my-4">{children}</p>;
export const B = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-[var(--ink)]">{children}</strong>;
export const C = ({ children }: { children: ReactNode }) => (
  <code className="font-mono text-[0.86em] rounded-[7px] bg-[var(--surface-2)] border border-[var(--line)] px-1.5 py-0.5 text-[var(--ink)] [overflow-wrap:anywhere]">{children}</code>
);
export const A = ({ href, children }: { href: string; children: ReactNode }) => {
  const ext = /^https?:/.test(href);
  return (
    <a href={href} className="text-[var(--volt-text)] underline underline-offset-[3px] decoration-1 hover:decoration-2 [overflow-wrap:anywhere]" {...(ext ? { target: "_blank", rel: "noreferrer" } : {})}>
      {children}
    </a>
  );
};
export const UL = ({ children }: { children: ReactNode }) => (
  <ul className="my-4 grid gap-2.5 pl-5 list-disc marker:text-[var(--subtle)] text-[16.5px] leading-[1.7] text-[var(--muted)]">{children}</ul>
);
export const OL = ({ children }: { children: ReactNode }) => (
  <ol className="my-4 grid gap-2.5 pl-6 list-decimal marker:text-[var(--subtle)] text-[16.5px] leading-[1.7] text-[var(--muted)]">{children}</ol>
);

/* ---------- code ---------- */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain-http origins (e.g. a phone on the LAN) have no clipboard API.
    const t = document.createElement("textarea");
    t.value = text;
    t.setAttribute("readonly", "");
    t.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  }
}

export function Code({ children, title, copy = true }: { children: string; title?: string; copy?: boolean }) {
  const [done, setDone] = useState(false);
  const text = children.replace(/^\n/, "").replace(/\s+$/, "");
  return (
    <div className="relative my-5 rounded-[18px] border border-[var(--line)] bg-[var(--surface)] overflow-hidden">
      {(title || copy) && (
        <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] pl-5 pr-2 h-11">
          <span className="label !text-[10.5px] truncate">{title ?? ""}</span>
          {copy && (
            <button
              className="inline-flex items-center gap-1.5 rounded-[10px] px-2.5 h-8 text-[13px] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-colors active:scale-[.98]"
              onClick={async () => {
                if (await copyText(text)) {
                  setDone(true);
                  setTimeout(() => setDone(false), 1500);
                }
              }}
              aria-label={done ? "Copied" : "Copy code"}
            >
              {done ? <IconCheck size={15} /> : <CopyIcon />}
              <span aria-live="polite">{done ? "Copied" : "Copy"}</span>
            </button>
          )}
        </div>
      )}
      <pre className="overflow-x-auto px-5 py-4 font-mono text-[13px] leading-[1.75] text-[var(--ink)]">
        <code>{text}</code>
      </pre>
    </div>
  );
}

const CopyIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </svg>
);

/* ---------- callouts ---------- */
const CALLOUT = {
  note: { box: "border-[var(--line)] bg-[var(--surface)]", dot: "bg-[var(--subtle)]", label: "Note" },
  tip: { box: "border-[color-mix(in_srgb,var(--ok)_45%,transparent)] bg-[var(--ok-tint)]", dot: "bg-[var(--ok)]", label: "Good to know" },
  warn: { box: "border-[color-mix(in_srgb,var(--alert)_50%,transparent)] bg-[var(--alert-tint)]", dot: "bg-[var(--alert)]", label: "Warning" },
  roadmap: { box: "border-[color-mix(in_srgb,var(--volt)_50%,transparent)] bg-[var(--volt-tint)]", dot: "bg-[var(--volt)]", label: "Roadmap" },
} as const;

export function Callout({ kind = "note", title, children }: { kind?: keyof typeof CALLOUT; title?: string; children: ReactNode }) {
  const c = CALLOUT[kind];
  return (
    <div className={`my-6 rounded-[18px] border px-5 py-4 ${c.box}`} role="note">
      <div className="flex items-center gap-2 label !text-[11px] !text-[var(--ink)]">
        <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />
        {title ?? c.label}
      </div>
      <div className="mt-2 text-[15.5px] leading-[1.7] text-[var(--muted)] [&_p]:my-0">{children}</div>
    </div>
  );
}

/* ---------- tables ---------- */
export function Table({ head, rows, mono = [] }: { head: string[]; rows: ReactNode[][]; mono?: number[] }) {
  return (
    <div className="my-6 overflow-x-auto rounded-[18px] border border-[var(--line)]">
      <table className={`w-full text-left text-[14.5px] leading-[1.6] ${head.length >= 4 ? "min-w-[640px]" : ""}`}>
        <thead>
          <tr className="border-b border-[var(--line)] bg-[var(--surface)]">
            {head.map((h) => (
              <th key={h} scope="col" className="label !text-[10.5px] font-normal px-4 py-3 whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b last:border-b-0 border-[var(--line)] align-top">
              {r.map((cell, j) => (
                <td key={j} className={`px-4 py-3 [overflow-wrap:anywhere] ${j === 0 ? "text-[var(--ink)]" : "text-[var(--muted)]"} ${mono.includes(j) ? "font-mono text-[13px]" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Verdict({ v }: { v: "ALLOW" | "WAIT" | "BLOCK" }) {
  const cls = v === "ALLOW" ? "badge-paid" : v === "WAIT" ? "badge-queued" : "badge-blocked";
  return <span className={`badge ${cls} whitespace-nowrap [overflow-wrap:normal]`}>{v}</span>;
}

/* ---------- screenshots ---------- */
export function Shot({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  return (
    <figure className="my-6">
      <img src={src} alt={alt} width={1440} height={900} loading="lazy" decoding="async" className="w-full h-auto rounded-[18px] border border-[var(--line)] bg-[var(--surface)]" />
      {caption && <figcaption className="mt-2.5 text-[13.5px] text-[var(--subtle)]">{caption}</figcaption>}
    </figure>
  );
}

/* ---------- FAQ ---------- */
export function Faq({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="grid gap-3 my-6">
      {items.map(([q, a]) => (
        <details key={q} className="group rounded-[18px] border border-[var(--line)] bg-[var(--surface)] px-5 open:pb-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[16.5px] font-medium text-[var(--ink)] [&::-webkit-details-marker]:hidden">
            {q}
            <span
              aria-hidden="true"
              className="grid place-items-center w-8 h-8 shrink-0 rounded-full border border-[var(--line)] text-[var(--muted)] transition-transform duration-300 ease-[cubic-bezier(.2,.8,.2,1)] group-open:rotate-45 group-open:bg-[var(--volt)] group-open:text-[var(--on-volt)] group-open:border-transparent"
            >
              +
            </span>
          </summary>
          <div className="text-[15.5px] leading-[1.7] text-[var(--muted)]">{a}</div>
        </details>
      ))}
    </div>
  );
}
