import { useEffect, useState } from "react";
import type { AgentRun, Decision, MarketView } from "./types.ts";

export const usd = (n: number | null | undefined, max = 2) =>
  n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: max, minimumFractionDigits: Math.min(2, max) });

/** Prices from $60 down to $0.0000018: keep ~4 significant digits. */
export function price(n: number | null | undefined) {
  if (n == null) return "—";
  if (n >= 1) return usd(n, 2);
  return "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 4, maximumFractionDigits: 20 });
}

export const compact = (n: number | null | undefined) =>
  n == null ? "—" : "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);

export const pct = (n: number | null | undefined) => (n == null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);

export const short = (s: string, n = 4) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

export function ago(iso: string | number) {
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(t).toLocaleDateString();
}

/** Static read-only build (Vercel): data comes from JSON snapshots in /demo/, nothing is sent. */
export const DEMO = import.meta.env.VITE_DEMO === "1";
const DEMO_FILES: [RegExp, string][] = [
  [/^\/api\/vault/, "vault"],
  [/^\/api\/feed/, "feed"],
  [/^\/api\/job/, "job"],
  [/^\/oracle\/market/, "market"],
  [/^\/oracle\/movers/, "movers"],
];
const src = (url: string) => {
  if (!DEMO) return url;
  const hit = DEMO_FILES.find(([re]) => re.test(url));
  return hit ? `/demo/${hit[1]}.json` : url;
};

/** Polls a JSON endpoint; `reload()` fetches right away. */
export function usePoll<T>(url: string, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(src(url));
        const j = await r.json();
        if (!alive) return;
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        setData(j);
        setError(null);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    };
    load();
    const id = setInterval(load, everyMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [url, everyMs, tick]);
  return { data, error, reload: () => setTick((t) => t + 1) };
}

/** Live market snapshot from the oracle's SSE feed (pushes every 10s). */
export function useMarket() {
  const [data, setData] = useState<MarketView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // ?snapshot: one fetch, no open stream (headless screenshots, README images).
    if (DEMO || new URLSearchParams(location.search).has("snapshot")) {
      fetch(src("/oracle/market"))
        .then((r) => r.json())
        .then(setData, (e) => setError(String(e)));
      return;
    }
    const es = new EventSource("/oracle/feed");
    es.addEventListener("market", (e) => {
      setData(JSON.parse((e as MessageEvent).data));
      setError(null);
    });
    es.addEventListener("error", (e) => {
      const d = (e as MessageEvent).data;
      setError(d ? JSON.parse(d).error : "oracle unreachable — is it running on :8787?");
    });
    return () => es.close();
  }, []);
  return { data, error };
}

// ── Decisions ──────────────────────────────────────────────────────────────

export const REASON_TEXT: Record<string, string> = {
  OK: "Inside the policy",
  FROZEN: "The owner froze the vault",
  DEPEG: "USDC is below the depeg floor",
  NOT_ALLOWLISTED: "Destination is not on the allowlist",
  OVER_TX_LIMIT: "Over the per-transaction limit",
  OVER_DAILY: "Over today's spending limit",
  FALLING_KNIFE: "Buying a token that crashed in the last 24h",
  STALE_PRICE: "The price attestation is too old",
  BAD_ORACLE: "Price not signed by the vault's oracle",
  TIMELOCK: "Big payment: waits for the timelock",
};

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Symbol if known; a mint the API could not resolve becomes "token Abcd…wxyz". */
export const tokenLabel = (asset: string) => (MINT_RE.test(asset) ? `token ${short(asset, 4)}` : asset);

/**
 * Flattens runs (newest first) into pay/buy decisions, newest first. Re-runs of
 * the same scenario that produced the same request and verdict collapse into
 * one row (the newest), with the earlier on-chain decisions kept in `repeats`.
 */
export function toDecisions(runs: AgentRun[], payees: Map<string, string>): Decision[] {
  const cancelled = new Set(runs.flatMap((r) => r.actions.filter((a) => a.action === "cancel" && !a.error).map((a) => a.request_id ?? Number(a.request.request_id))));
  const out: Decision[] = [];
  for (const run of runs) {
    const acts = run.actions.filter((a) => a.action !== "cancel");
    for (let i = acts.length - 1; i >= 0; i--) {
      const a = acts[i];
      const rawDest = a.request.payee ?? a.request.dest ?? "";
      const target =
        a.action === "buy" ? `Buy ${tokenLabel(a.coingecko?.asset ?? a.request.asset ?? "")}` : (payees.get(rawDest) ?? rawDest) || "Unknown";
      const subtitle =
        a.actor === "guard-check"
          ? a.request.label ?? "Guard check"
          : [a.request.invoice_ref, a.request.memo].filter(Boolean).join(" · ") || run.title;
      out.push({
        key: `${run.at}#${i}`,
        run,
        action: a,
        verdict: a.verdict ?? "ERROR",
        cancelled: a.request_id != null && cancelled.has(a.request_id),
        target,
        subtitle,
        amount: a.usd_value ?? Number(a.request.amount_usdc ?? 0),
        at: run.at,
        repeats: [],
      });
    }
  }
  const byKey = new Map<string, Decision>();
  const merged: Decision[] = [];
  for (const d of out) {
    const a = d.action;
    const sig = [d.run.scenario, a.actor, a.action, d.target, d.verdict, a.reason_code, Math.round(d.amount), d.cancelled].join("|");
    const first = byKey.get(sig);
    if (first) first.repeats.push({ at: d.at, action: a });
    else {
      byKey.set(sig, d);
      merged.push(d);
    }
  }
  return merged;
}

export const initials = (name: string) => {
  if (MINT_RE.test(name)) return "?";
  if (/^Buy token /.test(name)) return "?";
  const w = name.replace(/^Buy /, "").split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "") + (w[1]?.[0] ?? w[0]?.[1] ?? "")).toUpperCase();
};

export const displayTarget = (t: string) => (t.length > 30 ? short(t, 5) : t);

export function downloadCsv(rows: Decision[]) {
  const head = ["time", "scenario", "actor", "action", "target", "amount_usd", "verdict", "reason_code", "reason", "usdc_price", "asset_price", "change_24h_pct", "simulated", "tx"];
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map((d) =>
    [
      d.at,
      d.run.scenario,
      d.action.actor,
      d.action.action,
      d.target,
      d.amount,
      d.cancelled ? "WAIT→CANCELLED" : d.verdict,
      d.action.reason_code,
      d.action.reason,
      d.action.coingecko?.usdc_usd,
      d.action.action === "buy" ? d.action.coingecko?.price_usd : "",
      d.action.action === "buy" ? d.action.coingecko?.change_24h_pct : "",
      d.action.simulated ? "yes" : "",
      d.action.tx,
    ]
      .map(esc)
      .join(","),
  );
  const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `syn-agent-decisions-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function post<T>(url: string, body: unknown): Promise<T> {
  if (DEMO) throw new Error("This is a read-only demo. Live runs are on Solana devnet.");
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

// ── Hash routing ───────────────────────────────────────────────────────────
export type View = "overview" | "pay" | "feed" | "allowlist" | "market" | "policy";
const VIEWS: View[] = ["overview", "pay", "feed", "allowlist", "market", "policy"];

export function useRoute(): [View, (v: View) => void] {
  const read = () => {
    const h = location.hash.replace(/^#\/?/, "").split("?")[0] as View;
    return VIEWS.includes(h) ? h : "overview";
  };
  const [view, setView] = useState<View>(read);
  useEffect(() => {
    const on = () => setView(read());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (v: View) => {
    if (v === view) return;
    const apply = () => {
      location.hash = `/${v}`;
      setView(v);
      scrollTo({ top: 0 });
    };
    const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (d.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) d.startViewTransition(apply);
    else apply();
  };
  return [view, go];
}

/** Landing-page deep link: /app/#/pay?preset=allow|wait|drain */
export type Preset = "allow" | "wait" | "drain";
export function readPreset(): Preset | null {
  const q = location.hash.split("?")[1];
  const p = q ? new URLSearchParams(q).get("preset") : null;
  return p === "allow" || p === "wait" || p === "drain" ? p : null;
}

// ── Safe localStorage ──────────────────────────────────────────────────────
export const store = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};
