// Calls the periodic reconcile route of a LOCAL server: node scripts/reconcile-all.ts
// The port comes from PORT (default 3100, the port agents use); another one: PORT=3200 node scripts/reconcile-all.ts
// Start your own server first (`npx next dev -p 3100`); the script never starts one and never touches the database itself.
// CRON_SECRET comes from the environment or .env.local and is never printed. Prints only the status code and the body.
// Answers: 202 {"accepted":true} (the sweep runs after the response; counters are in the server log), 401 wrong secret, 503 CRON_SECRET is not set on the server.
// The same by hand: curl -sS -X POST http://localhost:${PORT:-3100}/api/cron/reconcile -H "Authorization: Bearer $CRON_SECRET"
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const port = Number(process.env.PORT ?? "3100");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a port number (1-65535)");
const url = `http://localhost:${port}/api/cron/reconcile`;
const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${requireEnv("CRON_SECRET")}` } });
console.log(res.status, await res.text());
if (!res.ok) process.exitCode = 1;
