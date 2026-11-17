// Redeliver a real delivery to test replay protection. Usage: node --no-warnings scripts/p1-d-redeliver.ts <guid>
// Docs: https://docs.github.com/en/rest/apps/webhooks#list-deliveries-for-an-app-webhook
//       https://docs.github.com/en/rest/apps/webhooks#redeliver-a-delivery-for-an-app-webhook
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { createGitHubApp } from "../lib/github/client.ts";
loadEnvLocal();
const app = createGitHubApp();
const { data } = await app.octokit.request("GET /app/hook/deliveries", { per_page: 50 });
for (const d of data.slice(0, 8)) console.log("delivery", d.id, d.guid, d.event, "status", d.status_code);
const target = data.find((d) => d.guid === process.argv[2]);
if (!target) throw new Error("guid not found in recent deliveries");
const res = await app.octokit.request("POST /app/hook/deliveries/{delivery_id}/attempts", { delivery_id: target.id as number });
console.log("redeliver request HTTP", res.status);
