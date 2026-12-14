import { useState } from "react";
import type { Decision, Job } from "../types.ts";
import { downloadCsv } from "../lib.ts";
import { IconClock, IconDownload } from "../icons.tsx";
import { Attribution, CardTitle, DecisionRow } from "../components/bits.tsx";
import { AgentWorking } from "./Overview.tsx";

type Filter = "ALL" | "ALLOW" | "WAIT" | "BLOCK";
const LABEL: Record<Filter, string> = { ALL: "All", ALLOW: "Allowed", WAIT: "Waiting", BLOCK: "Blocked" };

export function FeedView({
  decisions,
  fresh,
  job,
  onOpen,
  onRun,
}: {
  decisions: Decision[];
  fresh: Set<string>;
  job: Job | null;
  onOpen: (d: Decision) => void;
  onRun: (scenario: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const count = (f: Filter) => (f === "ALL" ? decisions.length : decisions.filter((d) => d.verdict === f).length);
  const shown = filter === "ALL" ? decisions : decisions.filter((d) => d.verdict === filter);

  return (
    <div className="grid gap-4 sm:gap-5">
      <section className="card p-4 sm:p-6 min-w-0">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
          <h2 className="font-display font-semibold text-[21px] tracking-[-0.025em]">Agent feed</h2>
          <div className="flex items-center gap-2 min-w-0">
            <div className="seg min-w-0 overflow-x-auto" role="tablist" aria-label="Filter decisions">
              {(Object.keys(LABEL) as Filter[]).map((f) => (
                <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                  {LABEL[f]} <span className="opacity-60 tabular-nums">{count(f)}</span>
                </button>
              ))}
            </div>
            <button className="btn btn-sm shrink-0" onClick={() => downloadCsv(shown)} disabled={!shown.length} aria-label="Export CSV">
              <IconDownload size={16} /> <span className="hidden sm:inline">CSV</span>
            </button>
          </div>
        </div>

        {job?.status === "running" && (
          <div className="mb-2">
            <AgentWorking job={job} />
          </div>
        )}
        <div className="-mx-2 sm:-mx-3 divide-y divide-[var(--line)]">
          {shown.map((d) => (
            <DecisionRow key={d.key} d={d} onOpen={onOpen} fresh={fresh.has(d.key)} />
          ))}
        </div>
        {!shown.length && <p className="text-[14px] text-[var(--subtle)] py-6 text-center">Nothing here yet.</p>}
        <div className="mt-4 pt-3 border-t border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-[var(--subtle)]">Click a decision for the agent's memo, the CoinGecko figures and the transaction.</span>
          <Attribution />
        </div>
      </section>

      <section className="card p-4 sm:p-6 min-w-0">
        <CardTitle title="More scenarios" kicker="Owner demo" />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn" disabled={job?.status === "running"} onClick={() => onRun("big-invoice")}>
            <IconClock size={17} /> Big invoice
          </button>
          <p className="text-[13.5px] text-[var(--subtle)] min-w-0 flex-1">
            An $850 invoice: above the timelock threshold, so the program answers WAIT. Cancel it from Overview or from its detail panel.
          </p>
        </div>
      </section>
    </div>
  );
}
