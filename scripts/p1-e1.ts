// P1 e1: state before/after an app approval. Usage: node --no-warnings scripts/p1-e1.ts <repo> <pr> [approve]
// Docs: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
//       https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request
//       https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { requireP1RepoArg } from "../lib/github/repos.ts";
loadEnvLocal();
const repo = requireP1RepoArg(process.argv[2]);
const num = Number(process.argv[3]);
if (!Number.isInteger(num) || num <= 0) { console.error("PR number must be a positive integer"); process.exit(1); }
const mode = process.argv[4];
const org = getOrg();
const gh = await getInstallationClient();
async function show(label: string) {
  const { data: pr } = await gh.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", { owner: org, repo, pull_number: num });
  console.log(label, "author:", pr.user?.login, "mergeable:", pr.mergeable, "mergeable_state:", pr.mergeable_state, "state:", pr.state, "merged:", pr.merged);
  const revs = await gh.paginate("GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", { owner: org, repo, pull_number: num });
  console.log(label, "reviews:", JSON.stringify(revs.map((r) => ({ id: r.id, by: r.user?.login, type: r.user?.type, state: r.state, assoc: r.author_association }))));
}
await show("BEFORE");
if (mode === "approve") {
  const { data } = await gh.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", { owner: org, repo, pull_number: num, event: "APPROVE", body: "P1 check: app approval" });
  console.log("review created:", data.id, data.state);
  await new Promise((r) => setTimeout(r, 4000));
  await show("AFTER");
}
