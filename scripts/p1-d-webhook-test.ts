// P1 step d: send signed test deliveries to the receiver. Usage:
//   node --no-warnings scripts/p1-d-webhook-test.ts local   (direct to http://localhost:<PORT>)
//   node --no-warnings scripts/p1-d-webhook-test.ts proxy   (through WEBHOOK_PROXY_URL / smee; URL not printed)
// Docs: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
import { randomUUID } from "node:crypto";
import { sign } from "@octokit/webhooks-methods";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";

loadEnvLocal();
const mode = process.argv[2] ?? "local";
const url = mode === "proxy" ? requireEnv("WEBHOOK_PROXY_URL") : `http://localhost:${process.env.PORT ?? "3210"}/api/github/webhook`;
const secret = requireEnv("GITHUB_WEBHOOK_SECRET");
const body = JSON.stringify({ zen: "test", action: "opened" });

async function send(label: string, opts: { id: string; event: string; badSig?: boolean }) {
  const signature = opts.badSig ? "sha256=" + "0".repeat(64) : await sign(secret, body);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": opts.event,
      "x-github-delivery": opts.id,
      "x-hub-signature-256": signature,
    },
    body,
  });
  console.log(`${label}: HTTP ${res.status}`, (await res.text()).slice(0, 120));
}

const id = randomUUID();
await send("valid delivery (pull_request)", { id, event: "pull_request" });
await send("replay same delivery id     ", { id, event: "pull_request" });
await send("bad signature               ", { id: randomUUID(), event: "pull_request", badSig: true });
await send("valid (workflow_run)        ", { id: randomUUID(), event: "workflow_run" });
await send("valid (member)              ", { id: randomUUID(), event: "member" });
