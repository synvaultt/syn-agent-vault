export type Verdict = "ALLOW" | "WAIT" | "BLOCK";

export interface VaultView {
  vault: string;
  cluster: string;
  program_id: string;
  mint: string;
  agent: string;
  balance_usdc: number;
  frozen: boolean;
  policy: {
    per_tx_limit_usd: number;
    daily_limit_usd: number;
    timelock_above_usd: number;
    timelock_secs: number;
    max_24h_drop_pct_for_buys: number;
    usdc_depeg_floor_usd: number;
  };
  spent_today_usd: number;
  remaining_today_usd: number;
  allowlist: { name: string | null; address: string; team: string | null }[];
  attacker: string;
  owner_actions: boolean;
  pending: { address: string; request_id: number; dest: string; dest_name: string | null; amount_usdc: number; usd: number; unlock_at: number }[];
  links: { vault: string; program: string };
}

export interface ActionRecord {
  actor: "agent" | "guard-check" | "owner" | "manual";
  action: "pay" | "buy" | "cancel";
  request: Record<string, string>;
  verdict?: Verdict;
  reason?: string;
  reason_code?: number;
  usd_value?: number;
  request_id?: number;
  pending?: string | null;
  coingecko?: { asset: string | null; price_usd: number; change_24h_pct: number; usdc_usd: number; market_cap_usd: number | null; endpoints: string[]; oracle_ts?: number };
  simulated?: string | null;
  tx?: string;
  explorer?: string;
  error?: string;
}

export interface AgentRun {
  scenario: string;
  title: string;
  expected: string;
  simulated: string | null;
  cluster: string;
  at: string;
  model: string;
  task: string;
  documents: string[];
  memo: string;
  actions: ActionRecord[];
  coingecko_endpoints: string[];
  usage: { input_tokens: number; output_tokens: number };
}

export interface MarketToken {
  symbol: string | null;
  mint: string;
  price_usd: number | null;
  change_24h_pct: number | null;
  volume_24h_usd: number | null;
  market_cap_usd: number | null;
  last_updated_at: number | null;
  simulated: boolean;
}

export interface MarketView {
  tokens: MarketToken[];
  usdc_peg: { price_usd: number; real_price_usd: number; change_24h_pct: number | null; simulated: boolean };
  source: { provider: string; endpoints: string[]; fetched_at: number };
  simulated: null | { note: string };
  attribution: string;
}

export interface Job {
  id: number;
  scenario: string;
  status: "running" | "done" | "error";
  started_at: number;
  ended_at: number | null;
  log: string[];
  error: string | null;
}

export interface Mover {
  coingecko_id: string;
  symbol: string;
  name: string;
  mint: string;
  price_usd: number;
  change_24h_pct: number;
  market_cap_usd: number | null;
  volume_24h_usd: number | null;
}

/** One agent (or guard-check) request, flattened out of a run for lists. */
export interface Decision {
  key: string;
  run: AgentRun;
  action: ActionRecord;
  verdict: Verdict | "ERROR";
  cancelled: boolean;
  target: string;
  subtitle: string;
  amount: number;
  at: string;
  /** Identical earlier decisions (same scenario, request and verdict), newest first. */
  repeats: { at: string; action: ActionRecord }[];
}
