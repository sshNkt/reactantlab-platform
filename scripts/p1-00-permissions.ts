// P1 step 0: show permissions actually granted to the installation.
// Docs: https://docs.github.com/en/rest/apps/apps#get-an-installation-for-the-authenticated-app
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { createGitHubApp } from "../lib/github/client.ts";

loadEnvLocal();
const app = createGitHubApp();
const { data: appInfo } = await app.octokit.request("GET /app");
console.log("app:", appInfo?.slug, "| configured events:", JSON.stringify(appInfo?.events));
const { data } = await app.octokit.request("GET /app/installations/{installation_id}", {
  installation_id: Number(requireEnv("GITHUB_APP_INSTALLATION_ID")),
});
console.log("account:", data.account && "login" in data.account ? data.account.login : "?");
console.log("repository_selection:", data.repository_selection);
console.log("suspended_at:", data.suspended_at);
console.log("permissions:", JSON.stringify(data.permissions, null, 2));
console.log("events:", JSON.stringify(data.events));
