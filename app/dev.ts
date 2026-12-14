// One command for the local dashboard: oracle (if not already running),
// read-only API server, and Vite. Ctrl+C stops everything.
//   npm run dev -w app

import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const kids: ChildProcess[] = [];
const run = (cmd: string, args: string[], cwd: string) => {
  const c = spawn(cmd, args, { cwd, stdio: "inherit", env: process.env });
  kids.push(c);
  return c;
};

const oracleUp = await fetch("http://localhost:8787/health").then((r) => r.ok, () => false);
if (!oracleUp) run(process.execPath, [resolve(ROOT, "oracle/src/server.ts")], ROOT);
run(process.execPath, [resolve(HERE, "api-server.ts")], HERE);
run(resolve(ROOT, "node_modules/.bin/vite"), ["--host", "0.0.0.0"], HERE);

const stop = () => {
  kids.forEach((k) => k.kill());
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
