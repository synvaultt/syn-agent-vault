// Oracle signing key, stored in Solana CLI format (JSON array of 64 bytes)
// under keys/ (git-ignored). Only the public key is ever printed.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import nacl from "tweetnacl";
import bs58 from "bs58";

export interface OracleKey {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  address: string;
}

export function loadKey(path: string): OracleKey {
  if (!existsSync(path)) {
    throw new Error(`oracle key not found at ${path} — run \`npm run keygen -w oracle\` first`);
  }
  const bytes = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]);
  if (bytes.length !== 64) throw new Error(`${path} is not a 64-byte Solana keypair`);
  const kp = nacl.sign.keyPair.fromSecretKey(bytes);
  return { publicKey: kp.publicKey, secretKey: kp.secretKey, address: bs58.encode(kp.publicKey) };
}

/** Creates the key if missing; never overwrites an existing one. */
export function createKey(path: string): { key: OracleKey; created: boolean } {
  if (existsSync(path)) return { key: loadKey(path), created: false };
  mkdirSync(dirname(path), { recursive: true });
  const kp = nacl.sign.keyPair();
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600, flag: "wx" });
  return { key: loadKey(path), created: true };
}
