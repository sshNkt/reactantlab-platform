// P1 e2 "after". Docs: https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { getInviteState, requireP1RepoArg } from "../lib/github/repos.ts";
loadEnvLocal();
const repo = requireP1RepoArg(process.argv[2]);
const org = getOrg(); const user = requireEnv("GITHUB_TEST_USER");
const gh = await getInstallationClient();
const inv = await gh.paginate("GET /repos/{owner}/{repo}/invitations", { owner: org, repo });
console.log("pending invitations:", inv.length);
const c = await gh.request("GET /repos/{owner}/{repo}/collaborators/{username}", { owner: org, repo, username: user });
console.log("check collaborator: HTTP", c.status);
const { data } = await gh.request("GET /repos/{owner}/{repo}/collaborators/{username}/permission", { owner: org, repo, username: user });
console.log("permission:", data.permission, "role_name:", data.role_name);
console.log("state:", JSON.stringify(await getInviteState(gh, org, repo, user)));
