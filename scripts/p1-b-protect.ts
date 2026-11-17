// P1 step b: protect main and print the resulting protection. Usage: node --no-warnings scripts/p1-b-protect.ts <repo>
// Check-run names: https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { getMainProtection, protectMain, requireP1RepoArg } from "../lib/github/repos.ts";

loadEnvLocal();
const repo = requireP1RepoArg(process.argv[2]);
const org = getOrg(); const gh = await getInstallationClient();
const { data: runs } = await gh.request("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", { owner: org, repo, ref: "main" });
const names = runs.check_runs.map((r) => r.name);
console.log("check run names on main:", JSON.stringify(names));
const context = names.find((n) => n === "grade");
if (!context) throw new Error("grade check not found");
await protectMain(gh, org, repo, context);
const p = await getMainProtection(gh, org, repo);
console.log(JSON.stringify({
  required_approving_review_count: p.required_pull_request_reviews?.required_approving_review_count,
  contexts: p.required_status_checks?.contexts,
  checks: p.required_status_checks?.checks,
  enforce_admins: p.enforce_admins?.enabled,
}));
