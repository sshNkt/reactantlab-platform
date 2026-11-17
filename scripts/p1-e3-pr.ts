// P1 check e3: the app opens a PR in its own name. Usage: node --no-warnings scripts/p1-e3-pr.ts <repo>
// Docs: refs https://docs.github.com/en/rest/git/refs#create-a-reference
//       contents https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents
//       PR https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request , get https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { putFile, requireP1RepoArg } from "../lib/github/repos.ts";

loadEnvLocal();
const repo = requireP1RepoArg(process.argv[2]);
const org = getOrg(); const gh = await getInstallationClient();
const branch = "kai/p1-e3";
const { data: main } = await gh.request("GET /repos/{owner}/{repo}/git/ref/{ref}", { owner: org, repo, ref: "heads/main" });
// Create the branch only if it does not exist (404 on GET ref); any other error is rethrown.
try {
  await gh.request("GET /repos/{owner}/{repo}/git/ref/{ref}", { owner: org, repo, ref: `heads/${branch}` });
  console.log("branch exists");
} catch (e) {
  if ((e as { status?: number }).status !== 404) throw e;
  await gh.request("POST /repos/{owner}/{repo}/git/refs", { owner: org, repo, ref: `refs/heads/${branch}`, sha: main.object.sha });
  console.log("branch created");
}
console.log("file:", await putFile(gh, { owner: org, repo, path: "NOTES.md", content: "Opened by the platform app (P1 check e3).\n", message: "Add NOTES.md", branch }));
const { data: existing } = await gh.request("GET /repos/{owner}/{repo}/pulls", { owner: org, repo, head: `${org}:${branch}`, state: "open" });
const pr = existing[0] ?? (await gh.request("POST /repos/{owner}/{repo}/pulls", { owner: org, repo, title: "P1 e3: PR opened by the app", head: branch, base: "main", body: "Check e3. Do not merge." })).data;
console.log("PR:", pr.html_url, "author:", pr.user?.login, pr.user?.type);
