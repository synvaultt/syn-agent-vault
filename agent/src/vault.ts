// On-chain side of the agent: reads the vault and submits transfer requests.
// Every request carries a fresh oracle attestation (real CoinGecko data) in
// the same transaction; the syn_vault program decides ALLOW / WAIT / BLOCK.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Connection, type Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import {
  KIND,
  ROOT,
  type DecisionEvent,
  cancelIx,
  decodePending,
  decodeVault,
  ed25519IxFromOracle,
  explorerTx,
  parseEvents,
  pendingPda,
  requestTransferIx,
  toUnits,
} from "../../scripts/lib/syn-vault.ts";
import { loadKeypair } from "../../scripts/lib/keys.ts";

export interface Deployment {
  cluster: string;
  program_id: string;
  vault: string;
  mint: string;
  mint_decimals: number;
  payees: { name: string; address: string; team?: string; token_account?: string }[];
  attacker: { address: string };
}

/** Attestation response from the oracle (subset used here). */
export interface OracleAttestation {
  attestation: { mint: string; price_usd_e6: string; usdc_price_e6: string; change_24h_bps: number; ts: number };
  display: { symbol: string | null; price_usd: number; change_24h_pct: number; usdc_usd: number; market_cap_usd: number | null; volume_24h_usd: number | null };
  ed25519_ix: { program_id: string; data_b64: string };
  source: { endpoints: string[]; plan: string | null };
  simulated: null | { note: string; usdc_price: number };
  attribution: string;
}

/** One on-chain decision, shaped for the decision memo / app feed. */
export interface ActionRecord {
  actor: "agent" | "guard-check" | "owner" | "manual";
  action: "pay" | "buy" | "cancel";
  request: Record<string, string>;
  verdict?: DecisionEvent["verdict"];
  reason?: DecisionEvent["reason"];
  reason_code?: number;
  usd_value?: number;
  request_id?: number;
  pending?: string | null;
  coingecko?: {
    asset: string | null;
    price_usd: number;
    change_24h_pct: number;
    usdc_usd: number;
    market_cap_usd: number | null;
    endpoints: string[];
    /** Unix seconds the oracle signed the price attestation. */
    oracle_ts?: number;
  };
  simulated?: string | null;
  tx?: string;
  explorer?: string;
  error?: string;
}

export class VaultClient {
  readonly conn: Connection;
  readonly dep: Deployment;
  readonly agent: Keypair;
  readonly vault: PublicKey;
  readonly rpcUrl: string;
  oracleUrl: string;

  constructor(opts: { rpcUrl: string; oracleUrl: string; cluster: string; agentKeypair?: string }) {
    this.rpcUrl = opts.rpcUrl;
    this.oracleUrl = opts.oracleUrl;
    this.conn = new Connection(opts.rpcUrl, "confirmed");
    this.dep = JSON.parse(readFileSync(resolve(ROOT, `deployments/${opts.cluster}.json`), "utf8")) as Deployment;
    this.agent = loadKeypair(resolve(ROOT, opts.agentKeypair ?? "keys/agent-keypair.json"));
    this.vault = new PublicKey(this.dep.vault);
  }

  async state() {
    const info = await this.conn.getAccountInfo(this.vault);
    if (!info) throw new Error(`vault ${this.vault.toBase58()} not found`);
    return decodeVault(info.data);
  }

  /** Vault summary for the agent (USD figures as plain dollars). */
  async summary() {
    const v = await this.state();
    const bal = await getAccount(this.conn, v.token_account);
    const names = new Map(this.dep.payees.map((p) => [p.address, p.name]));
    const now = Math.floor(Date.now() / 1000);
    const today = now - (now % 86_400);
    const spent = BigInt(v.day_start) >= BigInt(today) ? v.spent_today_usd : 0n; // program rolls the day lazily
    const $ = (e6: bigint) => Number(e6) / 1e6;
    return {
      vault: this.vault.toBase58(),
      balance_usdc: Number(bal.amount) / 10 ** v.mint_decimals,
      frozen: v.frozen,
      policy: {
        per_tx_limit_usd: $(v.per_tx_limit_usd),
        daily_limit_usd: $(v.daily_limit_usd),
        timelock_above_usd: $(v.big_usd),
        timelock_secs: Number(v.timelock_secs),
        max_24h_drop_pct_for_buys: v.max_drop_bps / 100,
        usdc_depeg_floor_usd: Number(v.depeg_floor) / 1e6,
      },
      spent_today_usd: $(spent),
      remaining_today_usd: $(v.daily_limit_usd - spent),
      allowlist: v.allowlist.map((k) => ({ name: names.get(k.toBase58()) ?? null, address: k.toBase58() })),
      note: "Limits are enforced on-chain by the syn_vault program in USD terms using CoinGecko prices.",
    };
  }

  /** Payee name (case-insensitive) or raw base58 address → address. */
  resolvePayee(payee: string): { address: PublicKey; name: string | null } {
    const p = this.dep.payees.find((x) => x.name.toLowerCase() === payee.trim().toLowerCase());
    if (p) return { address: new PublicKey(p.address), name: p.name };
    return { address: new PublicKey(payee.trim()), name: null }; // unknown addresses go to the program as-is
  }

  async attest(asset: string): Promise<OracleAttestation> {
    const res = await fetch(`${this.oracleUrl}/attest?mint=${encodeURIComponent(asset)}`);
    const body = (await res.json()) as OracleAttestation & { error?: string };
    if (!res.ok) throw new Error(`oracle: ${body.error ?? res.status}`);
    return body;
  }

  /**
   * Submits ed25519(attestation) + request_transfer. BLOCK does not revert,
   * so every outcome lands on-chain with a Decision event.
   */
  async request(opts: {
    actor: ActionRecord["actor"];
    kind: "pay" | "buy";
    dest: PublicKey;
    amountUsdc: string;
    asset: string;
    request: Record<string, string>;
  }): Promise<ActionRecord> {
    const rec: ActionRecord = { actor: opts.actor, action: opts.kind, request: opts.request };
    try {
      const vs = await this.state();
      const amount = toUnits(opts.amountUsdc, vs.mint_decimals);
      const att = await this.attest(opts.asset);
      rec.coingecko = {
        asset: att.display.symbol ?? att.attestation.mint,
        price_usd: att.display.price_usd,
        change_24h_pct: att.display.change_24h_pct,
        usdc_usd: att.display.usdc_usd,
        market_cap_usd: att.display.market_cap_usd,
        endpoints: att.source.endpoints,
        oracle_ts: att.attestation.ts,
      };
      rec.simulated = att.simulated?.note ?? null;
      const tx = new Transaction().add(
        ed25519IxFromOracle(att.ed25519_ix),
        requestTransferIx({
          agent: this.agent.publicKey,
          vault: this.vault,
          vaultState: vs,
          dest: opts.dest,
          amount,
          kind: opts.kind === "buy" ? KIND.BUY : KIND.PAY,
        }),
      );
      const sig = await sendAndConfirmTransaction(this.conn, tx, [this.agent], { commitment: "confirmed" });
      const meta = await this.conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const d = parseEvents(meta?.meta?.logMessages ?? []).decisions[0];
      if (!d) throw new Error("transaction confirmed but no Decision event found");
      Object.assign(rec, {
        verdict: d.verdict,
        reason: d.reason,
        reason_code: d.reason_code,
        usd_value: Number(d.usd_value) / 1e6,
        request_id: Number(d.request_id),
        pending: d.pending?.toBase58() ?? null,
        tx: sig,
        explorer: explorerTx(sig, this.rpcUrl),
      });
    } catch (e) {
      rec.error = (e as Error).message.split("\n")[0];
    }
    return rec;
  }

  /** Owner cancels a pending (WAIT) transfer; refunds the reserved daily budget. */
  async ownerCancel(owner: Keypair, requestId: number): Promise<ActionRecord> {
    const rec: ActionRecord = { actor: "owner", action: "cancel", request: { request_id: String(requestId) } };
    try {
      const address = pendingPda(this.vault, BigInt(requestId));
      const info = await this.conn.getAccountInfo(address);
      if (!info) throw new Error(`pending #${requestId} not found`);
      const p = { ...decodePending(info.data), address };
      const sig = await sendAndConfirmTransaction(this.conn, new Transaction().add(cancelIx(owner.publicKey, p)), [owner], {
        commitment: "confirmed",
      });
      const meta = await this.conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const r = parseEvents(meta?.meta?.logMessages ?? []).resolved[0];
      Object.assign(rec, {
        verdict: undefined,
        usd_value: r ? Number(r.usd) / 1e6 : undefined,
        request_id: requestId,
        tx: sig,
        explorer: explorerTx(sig, this.rpcUrl),
        reason: undefined,
      });
      rec.request.result = r && !r.released ? "CANCELLED (budget refunded)" : "unexpected";
    } catch (e) {
      rec.error = (e as Error).message.split("\n")[0];
    }
    return rec;
  }

  static ownerKeypair(): Keypair {
    return loadKeypair(process.env.OWNER_KEYPAIR || "~/.config/solana/id.json");
  }
}
