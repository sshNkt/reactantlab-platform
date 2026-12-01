// P1 step a (part 2): generate repos from the template, with a normal and a reduced-permission token.
// Docs: https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
//       https://docs.github.com/en/rest/repos/repos#create-a-repository-using-a-template
import { Octokit } from "@octokit/rest";
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { createGitHubApp, getInstallationClient, getOrg } from "../lib/github/client.ts";
import { assertP1Repo, generateFromTemplate } from "../lib/github/repos.ts";
import { codeText } from "../lib/tickets/errors.ts";

loadEnvLocal();
const org = getOrg();
const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
const main = assertP1Repo(`p1-check-${date}`);
const reduced = assertP1Repo(`${main}-noworkflows`);
const app = createGitHubApp();
const gh = await getInstallationClient(app);
const base = { templateOwner: org, templateRepo: "slotly-template-p1", owner: org, description: "P1 check repository" };

const r1 = await generateFromTemplate(gh, { ...base, name: main });
console.log(`1) normal token -> ${r1.repo.html_url} created=${r1.created}`);

// Reduced token: permissions are requested explicitly, workflows is omitted. The token is never printed.
const { data: tok } = await app.octokit.request("POST /app/installations/{installation_id}/access_tokens", {
  installation_id: Number(requireEnv("GITHUB_APP_INSTALLATION_ID")),
  permissions: { administration: "write", contents: "write", metadata: "read" },
});
console.log("reduced token permissions:", JSON.stringify(tok.permissions));
const gh2 = new Octokit({ auth: tok.token, userAgent: "reactantlab-platform" });
try {
  const r2 = await generateFromTemplate(gh2, { ...base, name: reduced });
  console.log(`2) reduced token -> ${r2.repo.html_url} created=${r2.created}`);
} catch (e) {
  console.log("2) reduced token FAILED:", codeText(e));
} finally {
  // Revoke the short-lived reduced token after use.
  // https://docs.github.com/en/rest/apps/installations#revoke-an-installation-access-token
  await gh2.request("DELETE /installation/token").catch((e: unknown) => console.log("token revoke failed:", codeText(e)));
}
