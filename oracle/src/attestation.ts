// Price attestation: the exact 64-byte message the on-chain program parses.
//
//   mint[32] | price_usd_e6 u64 | usdc_price_e6 u64 | change_24h_bps i64 | ts i64
//
// All integers little-endian. Must stay in sync with
// programs/syn_vault/src/lib.rs (Attestation::parse, ATTESTATION_LEN).

import nacl from "tweetnacl";
import bs58 from "bs58";

export const ATTESTATION_LEN = 64;
export const ED25519_PROGRAM_ID = "Ed25519SigVerify111111111111111111111111111";

export interface Attestation {
  /** Mainnet mint whose price is attested (base58). */
  mint: string;
  /** Asset price in micro-USD. */
  price_usd_e6: bigint;
  /** USDC price in micro-USD (peg check). */
  usdc_price_e6: bigint;
  /** 24h change of the asset, basis points (-3000 = -30%). */
  change_24h_bps: bigint;
  /** Unix seconds when the oracle produced the attestation. */
  ts: bigint;
}

export function decodeMint(mint: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = bs58.decode(mint);
  } catch {
    throw new Error(`invalid base58 mint: ${mint}`);
  }
  if (bytes.length !== 32) throw new Error(`mint must be 32 bytes: ${mint}`);
  return bytes;
}

export function encodeAttestation(a: Attestation): Uint8Array {
  const buf = new Uint8Array(ATTESTATION_LEN);
  const view = new DataView(buf.buffer);
  buf.set(decodeMint(a.mint), 0);
  view.setBigUint64(32, a.price_usd_e6, true);
  view.setBigUint64(40, a.usdc_price_e6, true);
  view.setBigInt64(48, a.change_24h_bps, true);
  view.setBigInt64(56, a.ts, true);
  return buf;
}

export function decodeAttestation(msg: Uint8Array): Attestation {
  if (msg.length !== ATTESTATION_LEN) throw new Error(`attestation must be ${ATTESTATION_LEN} bytes`);
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return {
    mint: bs58.encode(msg.slice(0, 32)),
    price_usd_e6: view.getBigUint64(32, true),
    usdc_price_e6: view.getBigUint64(40, true),
    change_24h_bps: view.getBigInt64(48, true),
    ts: view.getBigInt64(56, true),
  };
}

export function sign(msg: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return nacl.sign.detached(msg, secretKey);
}

export function verify(msg: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  return nacl.sign.detached.verify(msg, signature, publicKey);
}

/**
 * Data for the native ed25519 precompile instruction, with pubkey, signature
 * and message embedded in the instruction itself (all instruction indices =
 * u16::MAX). Same layout as web3.js Ed25519Program.createInstructionWithPublicKey,
 * and the only layout the program accepts.
 */
export function ed25519InstructionData(publicKey: Uint8Array, signature: Uint8Array, msg: Uint8Array): Uint8Array {
  const HEADER = 16;
  const pkOff = HEADER;
  const sigOff = pkOff + 32;
  const msgOff = sigOff + 64;
  const data = new Uint8Array(msgOff + msg.length);
  const view = new DataView(data.buffer);
  data[0] = 1; // num signatures
  data[1] = 0; // padding
  const offsets = [sigOff, 0xffff, pkOff, 0xffff, msgOff, msg.length, 0xffff];
  offsets.forEach((v, i) => view.setUint16(2 + i * 2, v, true));
  data.set(publicKey, pkOff);
  data.set(signature, sigOff);
  data.set(msg, msgOff);
  return data;
}

/** USD float → micro-USD integer. */
export function toE6(usd: number): bigint {
  if (!Number.isFinite(usd) || usd < 0) throw new Error(`invalid USD price: ${usd}`);
  return BigInt(Math.round(usd * 1_000_000));
}

/**
 * Percent float (CoinGecko usd_24h_change, e.g. -3.21) → basis points.
 * Missing data throws: attesting "0% change" for an unknown would let a BUY
 * slip past the falling-knife check.
 */
export function pctToBps(pct: number | null | undefined): bigint {
  if (pct == null || !Number.isFinite(pct)) throw new Error("missing 24h change");
  return BigInt(Math.round(pct * 100));
}
