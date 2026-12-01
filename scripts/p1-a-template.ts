// P1 step a: create the template repository (idempotent). Stops cleanly if the app lacks "Workflows: write".
// Run: node --no-warnings scripts/p1-a-template.ts
// Docs: see lib/github/repos.ts for each endpoint.
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { assertP1Repo, ensureOrgRepo, markAsTemplate, putFile } from "../lib/github/repos.ts";
import { codeText } from "../lib/tickets/errors.ts";
import { GRADE_WORKFLOW, TEMPLATE_FILES } from "../lib/github/p1-template.ts";

loadEnvLocal();
const org = getOrg();
const name = assertP1Repo("slotly-template-p1");
const gh = await getInstallationClient();

const repo = await ensureOrgRepo(gh, org, name, "P1 check template (not the real Slotly template)");
console.log("repo:", repo.html_url);
for (const [path, content] of Object.entries(TEMPLATE_FILES)) {
  console.log(`file ${path}:`, await putFile(gh, { owner: org, repo: name, path, content, message: `Add ${path}` }));
}
try {
  console.log(
    "file .github/workflows/grade.yml:",
    await putFile(gh, {
      owner: org,
      repo: name,
      path: ".github/workflows/grade.yml",
      content: GRADE_WORKFLOW,
      message: "Add grade workflow",
    }),
  );
} catch (e) {
  console.log("WORKFLOW FILE FAILED:", codeText(e));
  process.exit(2);
}
await markAsTemplate(gh, org, name);
console.log("is_template: true");
