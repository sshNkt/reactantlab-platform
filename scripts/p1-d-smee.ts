// Forward smee.io deliveries (WEBHOOK_PROXY_URL) to the local dev server. The URL is never printed.
// Usage: node --no-warnings scripts/p1-d-smee.ts   (dev server on PORT, default 3210)
import SmeeClient from "smee-client";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const target = `http://localhost:${process.env.PORT ?? "3210"}/api/github/webhook`;
const smee = new SmeeClient({ source: requireEnv("WEBHOOK_PROXY_URL"), target, logger: { info: () => {}, error: (m: unknown) => console.error("smee error:", String(m).replace(/https?:\/\/\S+/g, "<url>")) } });
const events = await smee.start();
console.log("smee forwarding to", target);
process.on("SIGTERM", () => { events.close(); process.exit(0); });
