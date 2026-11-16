import type { InstallationClient } from "./client.ts";

type Gh = InstallationClient;

function status(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status: unknown }).status)
    : undefined;
}

/** Message safe for logs: status and API message only, never headers or tokens. */
export function safeError(error: unknown): string {
  const s = status(error);
  const msg = error instanceof Error ? error.message : String(error);
  return `${s ? `HTTP ${s}: ` : ""}${msg.split("\n")[0]}`;
}

const P1_REPO_PATTERN = /^p1-check-\d{8}(-noworkflows)?$/;
const P1_TEMPLATE_REPO = "slotly-template-p1";

/** Allowlist for P1 scripts: only the P1 template and p1-check-<yyyymmdd>[-noworkflows] repositories. */
export function assertP1Repo(name: string | undefined): string {
  if (!name) throw new Error("Repository name is required (e.g. p1-check-20261116)");
  if (name !== P1_TEMPLATE_REPO && !P1_REPO_PATTERN.test(name)) {
    throw new Error(`Repository "${name}" is not allowed: expected ${P1_TEMPLATE_REPO} or p1-check-<yyyymmdd>[-noworkflows]`);
  }
  return name;
}

/** For scripts: validate the CLI argument before any network call; print a clear message and exit 1. */
export function requireP1RepoArg(arg: string | undefined): string {
  try {
    return assertP1Repo(arg);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}

/** https://docs.github.com/en/rest/repos/repos#get-a-repository */
export async function getRepo(gh: Gh, owner: string, repo: string) {
  try {
    return (await gh.request("GET /repos/{owner}/{repo}", { owner, repo })).data;
  } catch (e) {
    if (status(e) === 404) return null;
    throw e;
  }
}

/** https://docs.github.com/en/rest/repos/repos#create-an-organization-repository */
export async function ensureOrgRepo(gh: Gh, org: string, name: string, description: string) {
  const existing = await getRepo(gh, org, name);
  if (existing) return existing;
  return (
    await gh.request("POST /orgs/{org}/repos", {
      org,
      name,
      description,
      private: false,
      auto_init: true,
    })
  ).data;
}

/** https://docs.github.com/en/rest/repos/repos#update-a-repository */
export async function markAsTemplate(gh: Gh, owner: string, repo: string) {
  return (await gh.request("PATCH /repos/{owner}/{repo}", { owner, repo, is_template: true })).data;
}

/**
 * Create or update a file; skips the write when the content is already identical.
 * https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents
 * Paths under .github/workflows additionally need the "Workflows: write" app permission.
 */
export async function putFile(
  gh: Gh,
  p: { owner: string; repo: string; path: string; content: string; message: string; branch?: string },
): Promise<"created" | "updated" | "unchanged"> {
  let sha: string | undefined;
  try {
    const { data } = await gh.request("GET /repos/{owner}/{repo}/contents/{path}", {
      owner: p.owner,
      repo: p.repo,
      path: p.path,
      ref: p.branch,
    });
    if (!Array.isArray(data) && data.type === "file") {
      sha = data.sha;
      if (Buffer.from(data.content, "base64").toString("utf8") === p.content) return "unchanged";
    }
  } catch (e) {
    if (status(e) !== 404) throw e;
  }
  await gh.request("PUT /repos/{owner}/{repo}/contents/{path}", {
    owner: p.owner,
    repo: p.repo,
    path: p.path,
    message: p.message,
    content: Buffer.from(p.content, "utf8").toString("base64"),
    branch: p.branch,
    sha,
  });
  return sha ? "updated" : "created";
}

/** https://docs.github.com/en/rest/repos/repos#create-a-repository-using-a-template */
export async function generateFromTemplate(
  gh: Gh,
  p: { templateOwner: string; templateRepo: string; owner: string; name: string; description: string },
) {
  const existing = await getRepo(gh, p.owner, p.name);
  if (existing) return { repo: existing, created: false };
  const { data } = await gh.request("POST /repos/{template_owner}/{template_repo}/generate", {
    template_owner: p.templateOwner,
    template_repo: p.templateRepo,
    owner: p.owner,
    name: p.name,
    description: p.description,
    private: false,
  });
  return { repo: data, created: true };
}

/**
 * https://docs.github.com/en/rest/branches/branch-protection#update-branch-protection
 * PR required, 1 approval, required status check context, applies to admins too.
 */
export async function protectMain(gh: Gh, owner: string, repo: string, checkContext: string) {
  return (
    await gh.request("PUT /repos/{owner}/{repo}/branches/{branch}/protection", {
      owner,
      repo,
      branch: "main",
      required_status_checks: { strict: false, contexts: [checkContext] },
      enforce_admins: true,
      required_pull_request_reviews: { required_approving_review_count: 1 },
      restrictions: null,
    })
  ).data;
}

/** https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection */
export async function getMainProtection(gh: Gh, owner: string, repo: string) {
  return (await gh.request("GET /repos/{owner}/{repo}/branches/{branch}/protection", { owner, repo, branch: "main" })).data;
}

/**
 * Invite a user with write ("push") permission, not admin.
 * https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator
 */
export async function inviteCollaborator(gh: Gh, owner: string, repo: string, username: string) {
  const { status: code, data } = await gh.request("PUT /repos/{owner}/{repo}/collaborators/{username}", {
    owner,
    repo,
    username,
    permission: "push",
  });
  return { httpStatus: code, invitationId: (data as { id?: number } | undefined)?.id };
}

export type InviteState = "pending" | "accepted" | "none";

/**
 * Invitation state via API: a pending invitation is listed in
 * https://docs.github.com/en/rest/collaborators/invitations#list-repository-invitations
 * an accepted one makes this return 204 on
 * https://docs.github.com/en/rest/collaborators/collaborators#check-if-a-user-is-a-repository-collaborator
 */
export async function getInviteState(gh: Gh, owner: string, repo: string, username: string) {
  const invitations = await gh.paginate("GET /repos/{owner}/{repo}/invitations", { owner, repo, per_page: 100 });
  const pending = invitations.find((i) => i.invitee?.login?.toLowerCase() === username.toLowerCase());
  if (pending) return { state: "pending" as InviteState, permissions: pending.permissions, invitationId: pending.id };
  try {
    await gh.request("GET /repos/{owner}/{repo}/collaborators/{username}", { owner, repo, username });
    return { state: "accepted" as InviteState };
  } catch (e) {
    if (status(e) === 404) return { state: "none" as InviteState };
    throw e;
  }
}
