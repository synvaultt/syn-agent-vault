// Minimal TypeScript client for the syn_vault program: PDAs, instruction
// builders, account/event decoders. Hand-rolled Borsh (layouts are tiny and
// fixed) so it has no Anchor TS dependency. Shared by scripts, agent and app.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AccountMeta,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ED25519_PROGRAM_ID = new PublicKey("Ed25519SigVerify111111111111111111111111111");

/** Program ID: PROGRAM_ID env var, else the address in the built IDL. */
export function programId(): PublicKey {
  if (process.env.PROGRAM_ID) return new PublicKey(process.env.PROGRAM_ID);
  const idl = JSON.parse(readFileSync(resolve(ROOT, "target/idl/syn_vault.json"), "utf8")) as { address: string };
  return new PublicKey(idl.address);
}

// Discriminators from target/idl/syn_vault.json (sha256("global:<name>")[..8]).
const IX = {
  init_vault: [77, 79, 85, 150, 33, 217, 52, 106],
  set_policy: [40, 133, 12, 157, 235, 202, 2, 132],
  set_frozen: [62, 87, 99, 96, 206, 47, 204, 18],
  set_allowlist: [141, 30, 41, 131, 132, 7, 216, 134],
  set_keys: [231, 194, 150, 164, 112, 47, 205, 227],
  request_transfer: [212, 219, 87, 213, 196, 139, 61, 44],
  release: [253, 249, 15, 206, 28, 127, 193, 241],
  cancel: [232, 219, 223, 41, 219, 236, 220, 190],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
} as const;
const VAULT_DISC = Buffer.from([211, 8, 232, 43, 2, 152, 117, 119]);
const PENDING_DISC = Buffer.from([36, 180, 147, 170, 72, 175, 173, 126]);
const DECISION_DISC = Buffer.from([136, 24, 23, 216, 88, 62, 193, 38]);
const RESOLVED_DISC = Buffer.from([11, 160, 50, 191, 26, 122, 101, 26]);

export const VERDICT = ["ALLOW", "WAIT", "BLOCK"] as const;
export const REASON = [
  "OK",
  "FROZEN",
  "DEPEG",
  "NOT_ALLOWLISTED",
  "OVER_TX_LIMIT",
  "OVER_DAILY",
  "FALLING_KNIFE",
  "STALE_PRICE",
  "BAD_ORACLE",
  "TIMELOCK",
] as const;
export const KIND = { PAY: 0, BUY: 1 } as const;

/** All USD amounts are micro-USD (e6). */
export interface Policy {
  per_tx_limit_usd: bigint;
  daily_limit_usd: bigint;
  big_usd: bigint;
  timelock_secs: bigint;
  max_drop_bps: number;
  depeg_floor: bigint;
}

// ---------------------------------------------------------------------------
// Borsh helpers
// ---------------------------------------------------------------------------

class W {
  parts: Buffer[] = [];
  u8(v: number) { this.parts.push(Buffer.from([v])); return this; }
  u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u64(v: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); this.parts.push(b); return this; }
  i64(v: bigint) { const b = Buffer.alloc(8); b.writeBigInt64LE(v); this.parts.push(b); return this; }
  key(k: PublicKey) { this.parts.push(k.toBuffer()); return this; }
  bool(v: boolean) { return this.u8(v ? 1 : 0); }
  disc(d: readonly number[]) { this.parts.push(Buffer.from(d)); return this; }
  policy(p: Policy) {
    return this.u64(p.per_tx_limit_usd).u64(p.daily_limit_usd).u64(p.big_usd).i64(p.timelock_secs).u16(p.max_drop_bps).u64(p.depeg_floor);
  }
  done() { return Buffer.concat(this.parts); }
}

class R {
  o = 0;
  readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
  u8() { return this.b.readUInt8(this.o++); }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  u64() { const v = this.b.readBigUInt64LE(this.o); this.o += 8; return v; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return v; }
  bool() { return this.u8() !== 0; }
  key() { const k = new PublicKey(this.b.subarray(this.o, this.o + 32)); this.o += 32; return k; }
}

// ---------------------------------------------------------------------------
// PDAs
// ---------------------------------------------------------------------------

export function vaultPda(owner: PublicKey, pid = programId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.toBuffer()], pid)[0];
}

export function pendingPda(vault: PublicKey, requestId: bigint, pid = programId()): PublicKey {
  const id = Buffer.alloc(8);
  id.writeBigUInt64LE(requestId);
  return PublicKey.findProgramAddressSync([Buffer.from("pending"), vault.toBuffer(), id], pid)[0];
}

export function vaultTokenAddress(vault: PublicKey, mint: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, vault, true);
}

// ---------------------------------------------------------------------------
// Instructions
// ---------------------------------------------------------------------------

const m = (pubkey: PublicKey, isSigner = false, isWritable = false): AccountMeta => ({ pubkey, isSigner, isWritable });

export function initVaultIx(a: { owner: PublicKey; mint: PublicKey; policy: Policy; agent: PublicKey; oracle: PublicKey }) {
  const pid = programId();
  const vault = vaultPda(a.owner, pid);
  return new TransactionInstruction({
    programId: pid,
    keys: [
      m(a.owner, true, true),
      m(vault, false, true),
      m(a.mint),
      m(vaultTokenAddress(vault, a.mint), false, true),
      m(TOKEN_PROGRAM_ID),
      m(ASSOCIATED_TOKEN_PROGRAM_ID),
      m(SystemProgram.programId),
    ],
    data: new W().disc(IX.init_vault).policy(a.policy).key(a.agent).key(a.oracle).done(),
  });
}

function ownerOnly(owner: PublicKey, data: Buffer) {
  const pid = programId();
  return new TransactionInstruction({ programId: pid, keys: [m(owner, true), m(vaultPda(owner, pid), false, true)], data });
}

export const setPolicyIx = (owner: PublicKey, p: Policy) => ownerOnly(owner, new W().disc(IX.set_policy).policy(p).done());
export const setFrozenIx = (owner: PublicKey, frozen: boolean) => ownerOnly(owner, new W().disc(IX.set_frozen).bool(frozen).done());
export const setKeysIx = (owner: PublicKey, agent: PublicKey, oracle: PublicKey) =>
  ownerOnly(owner, new W().disc(IX.set_keys).key(agent).key(oracle).done());
export function setAllowlistIx(owner: PublicKey, list: PublicKey[]) {
  const w = new W().disc(IX.set_allowlist);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(list.length);
  w.parts.push(len);
  list.forEach((k) => w.key(k));
  return ownerOnly(owner, w.done());
}

/**
 * request_transfer. MUST be placed immediately after the oracle's ed25519
 * instruction in the same transaction (the program reads index current−1).
 */
export function requestTransferIx(a: {
  agent: PublicKey;
  vault: PublicKey;
  vaultState: Pick<VaultState, "mint" | "token_account" | "next_request_id">;
  dest: PublicKey;
  amount: bigint;
  kind: number;
}) {
  const pid = programId();
  return new TransactionInstruction({
    programId: pid,
    keys: [
      m(a.agent, true, true),
      m(a.vault, false, true),
      m(a.vaultState.token_account, false, true),
      m(a.dest),
      m(getAssociatedTokenAddressSync(a.vaultState.mint, a.dest, true), false, true),
      m(pendingPda(a.vault, a.vaultState.next_request_id, pid), false, true),
      m(SYSVAR_INSTRUCTIONS_PUBKEY),
      m(TOKEN_PROGRAM_ID),
      m(SystemProgram.programId),
    ],
    data: new W().disc(IX.request_transfer).u64(a.amount).u8(a.kind).done(),
  });
}

/** The oracle's /attest response carries the ed25519 precompile ix ready to embed. */
export function ed25519IxFromOracle(ix: { program_id: string; data_b64: string }) {
  if (ix.program_id !== ED25519_PROGRAM_ID.toBase58()) throw new Error("unexpected attestation program id");
  return new TransactionInstruction({ programId: ED25519_PROGRAM_ID, keys: [], data: Buffer.from(ix.data_b64, "base64") });
}

export function releaseIx(vault: PublicKey, vs: VaultState, p: PendingState & { address: PublicKey }) {
  return new TransactionInstruction({
    programId: programId(),
    keys: [
      m(vault),
      m(p.address, false, true),
      m(p.payer, false, true),
      m(vs.token_account, false, true),
      m(p.dest_token, false, true),
      m(TOKEN_PROGRAM_ID),
    ],
    data: new W().disc(IX.release).done(),
  });
}

export function cancelIx(owner: PublicKey, p: PendingState & { address: PublicKey }) {
  return new TransactionInstruction({
    programId: programId(),
    keys: [m(owner, true), m(p.vault, false, true), m(p.address, false, true), m(p.payer, false, true)],
    data: new W().disc(IX.cancel).done(),
  });
}

export function withdrawIx(owner: PublicKey, vs: VaultState, ownerToken: PublicKey, amount: bigint) {
  const pid = programId();
  return new TransactionInstruction({
    programId: pid,
    keys: [m(owner, true), m(vaultPda(owner, pid)), m(vs.token_account, false, true), m(ownerToken, false, true), m(TOKEN_PROGRAM_ID)],
    data: new W().disc(IX.withdraw).u64(amount).done(),
  });
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

export interface VaultState extends Policy {
  owner: PublicKey;
  agent: PublicKey;
  oracle: PublicKey;
  mint: PublicKey;
  token_account: PublicKey;
  mint_decimals: number;
  spent_today_usd: bigint;
  day_start: bigint;
  frozen: boolean;
  next_request_id: bigint;
  bump: number;
  allowlist: PublicKey[];
}

export function decodeVault(data: Buffer): VaultState {
  if (!data.subarray(0, 8).equals(VAULT_DISC)) throw new Error("not a syn_vault Vault account");
  const r = new R(data);
  r.o = 8;
  const v = {
    owner: r.key(),
    agent: r.key(),
    oracle: r.key(),
    mint: r.key(),
    token_account: r.key(),
    mint_decimals: r.u8(),
    per_tx_limit_usd: r.u64(),
    daily_limit_usd: r.u64(),
    big_usd: r.u64(),
    timelock_secs: r.i64(),
    max_drop_bps: r.u16(),
    depeg_floor: r.u64(),
    spent_today_usd: r.u64(),
    day_start: r.i64(),
    frozen: r.bool(),
    next_request_id: r.u64(),
    bump: r.u8(),
    allowlist: [] as PublicKey[],
  };
  const n = r.u32();
  for (let i = 0; i < n; i++) v.allowlist.push(r.key());
  return v;
}

export interface PendingState {
  vault: PublicKey;
  request_id: bigint;
  payer: PublicKey;
  dest: PublicKey;
  dest_token: PublicKey;
  amount: bigint;
  usd: bigint;
  day_start: bigint;
  unlock_at: bigint;
  bump: number;
}

export function decodePending(data: Buffer): PendingState {
  if (!data.subarray(0, 8).equals(PENDING_DISC)) throw new Error("not a syn_vault Pending account");
  const r = new R(data);
  r.o = 8;
  return {
    vault: r.key(),
    request_id: r.u64(),
    payer: r.key(),
    dest: r.key(),
    dest_token: r.key(),
    amount: r.u64(),
    usd: r.u64(),
    day_start: r.i64(),
    unlock_at: r.i64(),
    bump: r.u8(),
  };
}

export interface DecisionEvent {
  vault: PublicKey;
  request_id: bigint;
  kind: number;
  verdict: (typeof VERDICT)[number];
  reason: (typeof REASON)[number];
  reason_code: number;
  amount: bigint;
  dest: PublicKey;
  usd_value: bigint;
  price: bigint;
  usdc_price: bigint;
  change_24h_bps: bigint;
  asset_mint: PublicKey;
  pending: PublicKey | null;
  ts: bigint;
}

export interface PendingResolvedEvent {
  vault: PublicKey;
  request_id: bigint;
  released: boolean;
  amount: bigint;
  usd: bigint;
  ts: bigint;
}

/** Extracts Anchor events from a transaction's log messages. */
export function parseEvents(logs: readonly string[]) {
  const decisions: DecisionEvent[] = [];
  const resolved: PendingResolvedEvent[] = [];
  for (const line of logs) {
    if (!line.startsWith("Program data: ")) continue;
    const b = Buffer.from(line.slice(14), "base64");
    const r = new R(b);
    r.o = 8;
    if (b.subarray(0, 8).equals(DECISION_DISC)) {
      const vault = r.key();
      const request_id = r.u64();
      const kind = r.u8();
      const verdict = r.u8();
      const reason_code = r.u8();
      decisions.push({
        vault,
        request_id,
        kind,
        verdict: VERDICT[verdict],
        reason_code,
        reason: REASON[reason_code],
        amount: r.u64(),
        dest: r.key(),
        usd_value: r.u64(),
        price: r.u64(),
        usdc_price: r.u64(),
        change_24h_bps: r.i64(),
        asset_mint: r.key(),
        pending: r.u8() ? r.key() : null,
        ts: r.i64(),
      });
    } else if (b.subarray(0, 8).equals(RESOLVED_DISC)) {
      resolved.push({ vault: r.key(), request_id: r.u64(), released: r.bool(), amount: r.u64(), usd: r.u64(), ts: r.i64() });
    }
  }
  return { decisions, resolved };
}

export function explorerTx(sig: string, rpcUrl: string): string {
  return `https://explorer.solana.com/tx/${sig}${clusterParam(rpcUrl)}`;
}

export function explorerAddress(addr: PublicKey | string, rpcUrl: string): string {
  return `https://explorer.solana.com/address/${addr.toString()}${clusterParam(rpcUrl)}`;
}

function clusterParam(rpcUrl: string): string {
  if (rpcUrl.includes("devnet")) return "?cluster=devnet";
  if (rpcUrl.includes("localhost") || rpcUrl.includes("127.0.0.1")) return `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
  return "";
}

/** "1.5" USDC → raw units, exact (no float). */
export function toUnits(amount: string, decimals: number): bigint {
  const [i, f = ""] = amount.split(".");
  if (!/^\d+$/.test(i) || !/^\d*$/.test(f) || f.length > decimals) throw new Error(`bad amount: ${amount}`);
  return BigInt(i) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}

export const usd = (e6: bigint) => `$${(Number(e6) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
