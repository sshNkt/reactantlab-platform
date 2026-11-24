// Calls the periodic reconcile route of a LOCAL server: node scripts/reconcile-all.ts
// Start your own server first (`npx next dev -p 3100`); the script never starts one and never touches the database itself.
// CRON_SECRET comes from the environment or .env.local and is never printed. Prints only the status code and the body.
// Answers: 202 {"accepted":true} (the sweep runs after the response; counters are in the server log), 401 wrong secret, 503 CRON_SECRET is not set on the server.
// The same by hand: curl -sS -X POST http://localhost:3100/api/cron/reconcile -H "Authorization: Bearer $CRON_SECRET"
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const url = "http://localhost:3100/api/cron/reconcile";
const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${requireEnv("CRON_SECRET")}` } });
console.log(res.status, await res.text());
if (!res.ok) process.exitCode = 1;
