// Creates keys/oracle-keypair.json if it does not exist. Prints only the pubkey.
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createKey } from "./keys.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const path = resolve(ROOT, process.env.ORACLE_KEYPAIR ?? "keys/oracle-keypair.json");
const { key, created } = createKey(path);
console.log(`${created ? "created" : "exists "} ${path}`);
console.log(`oracle pubkey: ${key.address}`);
