import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion, stagger, useAnimate } from "motion/react";
import { EASE, MotionRoot, SPRING, STAGGER, useCalm } from "./motion.tsx";
import { LOCKUP } from "./brand.ts";
import { DEMO, displayTarget, post, store, toDecisions, useMarket, usePoll, useRoute, usd, type View } from "./lib.ts";
import type { AgentRun, Decision, Job, VaultView } from "./types.ts";
import { IconArrowLeft, IconSend, IconUsers } from "./icons.tsx";
import { IconBook, IconChart, IconDrop, IconExternal, IconFeed, IconHelp, IconHome, IconMoon, IconPlay, IconShield, IconSpinner, IconSun, IconSyringe, IconTrendDown } from "./icons.tsx";
import { Attribution } from "./components/bits.tsx";
import { ToastProvider, useToast } from "./components/Toasts.tsx";
import { DecisionSheet } from "./components/DecisionSheet.tsx";
import { Tour } from "./components/Tour.tsx";
import { OverviewView, SCENARIO_LABEL } from "./views/Overview.tsx";
import { FeedView } from "./views/Feed.tsx";
import { MarketScreen } from "./views/Market.tsx";
import { PolicyView } from "./views/Policy.tsx";
import { PayView } from "./views/Pay.tsx";
import { AllowlistView } from "./views/Allowlist.tsx";

const NAV: { id: View; label: string; short: string; icon: (p: { size?: number }) => ReactNode }[] = [
  { id: "overview", label: "Overview", short: "Home", icon: IconHome },
  { id: "pay", label: "Pay", short: "Pay", icon: IconSend },
  { id: "feed", label: "Agent feed", short: "Feed", icon: IconFeed },
  { id: "allowlist", label: "Allowlist", short: "Allowlist", icon: IconUsers },
  { id: "market", label: "Market", short: "Market", icon: IconChart },
  { id: "policy", label: "Policy", short: "Policy", icon: IconShield },
];

const SCENARIOS: { id: string; label: string; short: string; icon: (p: { size?: number }) => ReactNode; danger?: boolean }[] = [
  { id: "normal", label: "Run agent", short: "Run", icon: IconPlay },
  { id: "injection", label: "Inject prompt", short: "Inject", icon: IconSyringe, danger: true },
  { id: "crash", label: "Crash", short: "Crash", icon: IconTrendDown },
  { id: "depeg", label: "Depeg", short: "Depeg", icon: IconDrop },
];

const SNAPSHOT = new URLSearchParams(location.search).has("snapshot");

function useTheme(): [boolean, () => void] {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const flip = () => {
    const next = !dark;
    const apply = () => {
      document.documentElement.classList.toggle("dark", next);
      setDark(next);
    };
    const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (d.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) d.startViewTransition(apply);
    else apply();
    store.set("syn-theme", next ? "dark" : "light");
  };
  return [dark, flip];
}

function toastFor(d: Decision) {
  const to = displayTarget(d.target);
  const tag = d.action.reason_code != null ? ` (${d.action.reason_code} ${d.action.reason})` : "";
  if (d.verdict === "BLOCK") return { tone: "alert" as const, title: "Blocked.", text: `${usd(d.amount)} ${d.action.action === "buy" ? "for" : "to"} ${to} stayed in the vault${tag}.` };
  if (d.verdict === "WAIT") return { tone: "volt" as const, title: "Waiting.", text: `${usd(d.amount)} to ${to} is held by the timelock. The owner can cancel it.` };
  if (d.verdict === "ALLOW") return { tone: "ok" as const, title: d.action.action === "buy" ? "Bought." : "Paid.", text: `${usd(d.amount)} ${d.action.action === "buy" ? "of" : "to"} ${to.replace(/^Buy /, "")}.` };
  return { tone: "alert" as const, title: "Error.", text: d.action.error ?? "The request failed." };
}

function Shell() {
  const [view, go] = useRoute();
  const [dark, flipTheme] = useTheme();
  const toast = useToast();
  const vault = usePoll<VaultView>("/api/vault", 5000);
  const [jobRunning, setJobRunning] = useState(false);
  const feed = usePoll<{ runs: AgentRun[] }>("/api/feed", jobRunning ? 2500 : 6000);
  const jobPoll = usePoll<{ job: Job | null }>("/api/job", jobRunning ? 1200 : 6000);
  const market = useMarket();
  const job = jobPoll.data?.job ?? null;
  const [open, setOpen] = useState<Decision | null>(null);
  const [tour, setTour] = useState(() => !SNAPSHOT && !new URLSearchParams(location.search).has("notour") && !location.hash.includes("preset=") && store.get("syn-tour-seen") == null);

  const payees = useMemo(() => new Map((vault.data?.allowlist ?? []).filter((a) => a.name).map((a) => [a.address, a.name!])), [vault.data]);
  const decisions = useMemo(() => toDecisions(feed.data?.runs ?? [], payees), [feed.data, payees]);

  // New decisions → slide-in + toast.
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!feed.data) return;
    const keys = decisions.map((d) => d.key);
    if (!seen.current) {
      seen.current = new Set(keys);
      return;
    }
    const added = decisions.filter((d) => !seen.current!.has(d.key));
    if (!added.length) return;
    added.forEach((d) => seen.current!.add(d.key));
    setFresh(new Set(added.map((d) => d.key)));
    added
      .slice(0, 3)
      .reverse()
      .forEach((d, i) => setTimeout(() => toast({ ...toastFor(d), action: { label: "Details", run: () => setOpen(d) } }), i * 450));
  }, [decisions, feed.data, toast]);

  // Job lifecycle.
  const lastJob = useRef<string | null>(null);
  useEffect(() => {
    setJobRunning(job?.status === "running");
    if (!job) return;
    const sig = `${job.id}:${job.status}`;
    if (lastJob.current && lastJob.current !== sig && job.status !== "running") {
      feed.reload();
      vault.reload();
      if (job.status === "error") toast({ tone: "alert", title: "Run failed.", text: job.error ?? "See the API log." });
    }
    lastJob.current = sig;
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (scenario: string) => {
    try {
      await post("/api/run", { scenario });
      setJobRunning(true);
      jobPoll.reload();
      toast({ tone: "plain", title: `${SCENARIO_LABEL[scenario]}:`, text: scenario === "depeg" ? "the agent is running with a SIMULATED USDC price of $0.97." : "the agent is on it. Decisions land here as the program answers." });
    } catch (e) {
      toast({ tone: "alert", title: "Can't start.", text: (e as Error).message });
    }
  };
  const freeze = async (frozen: boolean) => {
    try {
      await post("/api/freeze", { frozen });
      vault.reload();
      toast({ tone: frozen ? "alert" : "ok", title: frozen ? "Vault frozen." : "Vault active.", text: frozen ? "Every outflow is now blocked with reason 1 FROZEN." : "The agent can spend inside the policy again." });
    } catch (e) {
      toast({ tone: "alert", title: "Failed.", text: (e as Error).message });
    }
  };
  const cancel = async (id: number) => {
    try {
      await post("/api/cancel", { request_id: id });
      vault.reload();
      feed.reload();
      setOpen(null);
      toast({ tone: "ok", title: "Cancelled.", text: `Transfer #${id} will never be paid; its budget went back to today's limit.` });
    } catch (e) {
      toast({ tone: "alert", title: "Cancel failed.", text: (e as Error).message });
    }
  };
  const closeSheet = useCallback(() => setOpen(null), []);
  const closeTour = () => {
    setTour(false);
    store.set("syn-tour-seen", "1");
  };

  const running = job?.status === "running";
  const v = vault.data;

  return (
    <div className="min-h-dvh lg:pl-[264px]">
      {/* Sidebar (desktop) */}
      <aside className="hidden lg:flex fixed inset-y-0 left-0 w-[264px] flex-col border-r border-[var(--line)] bg-[var(--bg)] px-4 py-6 z-20">
        <a href="#/overview" className="px-2 h-9 w-[96px] text-[var(--ink)] [&>svg]:h-full [&>svg]:w-auto block" aria-label="Syn" dangerouslySetInnerHTML={{ __html: LOCKUP }} />
        <div className="px-2 mt-1 label !text-[10px]">Agent Vault</div>
        <nav className="mt-8 grid gap-1" aria-label="Main">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => go(n.id)} className={`nav-item relative ${view === n.id ? "on" : ""}`} aria-current={view === n.id ? "page" : undefined}>
              {view === n.id && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-[14px] bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--line)]" transition={SPRING} />}
              <span className="relative flex items-center gap-[14px]">
                <n.icon size={20} />
                {n.label}
              </span>
            </button>
          ))}
        </nav>
        <div className="mt-auto grid gap-1">
          <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[var(--line)] px-3 py-1.5 font-mono text-[11px] tracking-[.1em] uppercase text-[var(--muted)] mb-3">
            <span className={`w-2 h-2 rounded-full ${vault.error ? "bg-[var(--alert)]" : "bg-[var(--volt)]"}`} />
            {v?.cluster ?? "…"} · syn_vault
          </span>
          {v && (
            <a className="nav-link" href={v.links.program} target="_blank" rel="noreferrer">
              <IconExternal size={17} /> Program on Explorer
            </a>
          )}
          <a className="nav-link" href="/">
            <IconArrowLeft size={17} /> About Syn
          </a>
          <button className="nav-link" onClick={() => setTour(true)}>
            <IconHelp size={17} /> How it works
          </button>
          <a className="nav-link" href="/docs/">
            <IconBook size={17} /> Documentation
          </a>
          <div className="px-3 pt-2">
            <Attribution className="!text-[10px]" />
          </div>
        </div>
      </aside>

      {/* Top bar */}
      <header className="sticky top-0 z-30 bg-[var(--glass)] backdrop-blur-md border-b border-[var(--line)]">
        {DEMO && (
          <div role="status" className="border-b border-[color-mix(in_srgb,var(--volt)_40%,transparent)] bg-[var(--volt-tint)] px-4 sm:px-6 lg:px-10 py-2 text-[13px] leading-snug text-[var(--ink)]">
            <span className="font-semibold">Read-only demo · live runs are on Solana devnet.</span>{" "}
            <span className="text-[var(--muted)]">Decisions and vault state are a snapshot of the devnet runs; market data is a CoinGecko snapshot. Nothing here sends a transaction.</span>
          </div>
        )}
        <div className="px-4 sm:px-6 lg:px-10 pt-3 pb-3 lg:py-4 flex items-center gap-3">
          <a href="#/overview" className="lg:hidden h-7 w-[66px] shrink-0 text-[var(--ink)] [&>svg]:h-full [&>svg]:w-auto" aria-label="Syn" dangerouslySetInnerHTML={{ __html: LOCKUP }} />
          <div className="min-w-0 flex-1">
            <h1 className="font-display font-semibold text-[17px] lg:text-[21px] tracking-[-0.025em] leading-tight truncate">
              <span className="lg:hidden">Treasury vault</span>
              <span className="hidden lg:inline">Syn Labs treasury vault</span>
            </h1>
            <p className="hidden sm:block text-[13px] lg:text-[14px] text-[var(--subtle)] truncate">An AI agent spends here. Every request is checked on Solana with live CoinGecko prices.</p>
          </div>
          <div className={`${v?.owner_actions === false ? "hidden" : "hidden xl:flex"} items-center gap-2`}>
            {SCENARIOS.map((s) => (
              <ScenarioButton key={s.id} s={s} job={job} onRun={run} />
            ))}
          </div>
          <button className="icon-btn" onClick={() => setTour(true)} aria-label="Replay the tour" title="How it works">
            <IconHelp size={19} />
          </button>
          <button className="icon-btn" onClick={flipTheme} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} title="Theme">
            {dark ? <IconMoon size={18} /> : <IconSun size={18} />}
          </button>
        </div>
        <div className={`${v?.owner_actions === false ? "hidden" : "xl:hidden grid grid-cols-4 sm:flex"} gap-2 px-4 sm:px-6 lg:px-10 pb-3`}>
          {SCENARIOS.map((s) => (
            <ScenarioButton key={s.id} s={s} job={job} onRun={run} compact />
          ))}
        </div>
      </header>

      <main className="px-4 sm:px-6 lg:px-10 py-5 sm:py-7 pb-[calc(110px+env(safe-area-inset-bottom))] lg:pb-12 max-w-[1320px]">
        {vault.error && !v && (
          <div className="card p-4 mb-4 text-[14px] text-[var(--alert-text)] border-[color-mix(in_srgb,var(--alert)_40%,transparent)]">
            Vault unavailable: {vault.error}. Is the local validator running and <span className="font-mono">npm run setup-local -w scripts</span> done?
          </div>
        )}
        {v?.frozen && (
          <div className="rounded-[18px] border border-[color-mix(in_srgb,var(--alert)_55%,transparent)] bg-[var(--alert-tint)] px-4 py-3 mb-4 text-[14.5px] animate-alert">
            <span className="font-semibold text-[var(--alert-text)]">Vault frozen.</span> Every request is blocked with reason 1 FROZEN until the owner unfreezes it.
          </div>
        )}
        <ViewIn key={view}>
          {view === "overview" && (
            <OverviewView vault={v} market={market.data} decisions={decisions} fresh={fresh} job={job} onOpen={setOpen} onFreeze={freeze} onCancel={cancel} go={go} />
          )}
          {view === "pay" && (
            <PayView
              vault={v}
              market={market.data}
              job={job}
              onRun={run}
              onPaid={() => {
                feed.reload();
                vault.reload();
              }}
            />
          )}
          {view === "allowlist" && <AllowlistView vault={v} onChanged={() => vault.reload()} />}
          {view === "feed" && <FeedView decisions={decisions} fresh={fresh} job={job} onOpen={setOpen} onRun={run} />}
          {view === "market" && (
            <MarketScreen market={market.data} error={market.error} floor={v?.policy.usdc_depeg_floor_usd ?? 0.985} maxDrop={v?.policy.max_24h_drop_pct_for_buys ?? 15} />
          )}
          {view === "policy" && <PolicyView vault={v} market={market.data} />}
        </ViewIn>
        {running && <span className="sr-only">The agent is running.</span>}
      </main>

      {/* Bottom tab bar (mobile) */}
      <nav
        className="lg:hidden fixed z-30 left-3 right-3 bottom-[calc(10px+env(safe-area-inset-bottom))] rounded-[22px] border border-[var(--line)] bg-[var(--surface)]/95 backdrop-blur-md shadow-[0_18px_50px_-20px_rgba(0,0,0,.6)] grid grid-cols-6 p-1.5"
        aria-label="Main"
      >
        {NAV.map((n) => (
          <button key={n.id} onClick={() => go(n.id)} className={`tab-item relative ${view === n.id ? "on" : ""}`} aria-current={view === n.id ? "page" : undefined}>
            {view === n.id && <motion.span layoutId="tab-pill" className="absolute inset-0 rounded-2xl bg-[var(--surface-2)]" transition={SPRING} />}
            <span className="relative flex flex-col items-center gap-[3px] min-w-0 max-w-full">
              <n.icon size={21} />
              <span className="truncate max-w-full">{n.short}</span>
            </span>
          </button>
        ))}
      </nav>

      <DecisionSheet d={open} vault={v} onClose={closeSheet} onCancel={cancel} />
      <Tour open={tour} onClose={closeTour} />
    </div>
  );
}

/** A view's entrance: its cards fade up one after another (60–80 ms apart), once. */
function ViewIn({ children }: { children: ReactNode }) {
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const calm = useCalm();
  useLayoutEffect(() => {
    if (calm || !scope.current) return;
    const cards = [...scope.current.querySelectorAll<HTMLElement>(".card, [data-enter]")].filter((el) => !el.parentElement?.closest(".card"));
    if (!cards.length) return;
    animate(cards, { opacity: [0, 1], y: [16, 0] }, { duration: 0.45, ease: EASE, delay: stagger(STAGGER) });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={scope}>{children}</div>;
}

function ScenarioButton({ s, job, onRun, compact }: { s: (typeof SCENARIOS)[number]; job: Job | null; onRun: (id: string) => void; compact?: boolean }) {
  const running = job?.status === "running";
  const mine = running && job?.scenario === s.id;
  return (
    <button className={`btn btn-sm shrink-0 ${compact ? "max-sm:!px-1.5 max-sm:!gap-1.5" : ""} ${s.danger ? "btn-danger" : ""} ${mine ? "is-running" : ""}`} disabled={running} onClick={() => onRun(s.id)} title={running ? "The agent is busy" : undefined}>
      {mine ? <IconSpinner size={15} /> : <s.icon size={15} />}
      {compact ? (
        <>
          <span className="sm:hidden">{s.short}</span>
          <span className="hidden sm:inline">{s.label}</span>
        </>
      ) : (
        s.label
      )}
    </button>
  );
}

export default function App() {
  return (
    <MotionRoot>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </MotionRoot>
  );
}
