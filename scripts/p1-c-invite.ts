// P1 step c / e2: invite GITHUB_TEST_USER (write) and show invitation state. Usage: node --no-warnings scripts/p1-c-invite.ts <repo> [--no-invite]
// Docs: https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator
//       https://docs.github.com/en/rest/collaborators/invitations#list-repository-invitations
//       https://docs.github.com/en/rest/collaborators/collaborators#check-if-a-user-is-a-repository-collaborator
//       https://docs.github.com/en/rest/orgs/members#check-organization-membership-for-a-user
import { loadEnvLocal } from "../lib/github/load-env.ts";
import { requireEnv } from "../lib/github/env.ts";
import { getInstallationClient, getOrg } from "../lib/github/client.ts";
import { getInviteState, inviteCollaborator, requireP1RepoArg } from "../lib/github/repos.ts";
import { codeText } from "../lib/tickets/errors.ts";

loadEnvLocal();
const repo = requireP1RepoArg(process.argv[2]);
const org = getOrg(); const user = requireEnv("GITHUB_TEST_USER");
const gh = await getInstallationClient();
console.log("test user:", user);
try {
  await gh.request("GET /orgs/{org}/members/{username}", { org, username: user });
  console.log("org member: yes");
} catch (e) { console.log("org membership check:", codeText(e)); }
if (!process.argv.includes("--no-invite")) console.log("invite:", JSON.stringify(await inviteCollaborator(gh, org, repo, user)));
const inv = await gh.paginate("GET /repos/{owner}/{repo}/invitations", { owner: org, repo });
for (const i of inv) console.log("invitation:", JSON.stringify({ id: i.id, invitee: i.invitee?.login, inviter: i.inviter?.login, permissions: i.permissions, created_at: i.created_at, html_url: i.html_url }));
console.log("state:", JSON.stringify(await getInviteState(gh, org, repo, user)));
