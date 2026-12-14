// Keypair files in the Solana CLI JSON format (64-byte array). Secrets are
// never printed; new files are created with mode 0600 and never overwritten.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Keypair } from "@solana/web3.js";

export function expandHome(p: string): string {
  return p.startsWith("~/") ? resolve(homedir(), p.slice(2)) : p;
}

export function loadKeypair(path: string): Keypair {
  const raw = JSON.parse(readFileSync(expandHome(path), "utf8")) as number[];
  if (!Array.isArray(raw) || raw.length !== 64) throw new Error(`${path} is not a 64-byte Solana keypair file`);
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export function loadOrCreateKeypair(path: string): { kp: Keypair; created: boolean } {
  const p = expandHome(path);
  if (existsSync(p)) return { kp: loadKeypair(p), created: false };
  const kp = Keypair.generate();
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600, flag: "wx" });
  return { kp, created: true };
}
