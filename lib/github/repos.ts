import { DbError } from "../tickets/errors.ts";
import type { InstallationClient } from "./client.ts";

type Gh = InstallationClient;

function status(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status: unknown }).status)
    : undefined;
}

/** Message safe for logs: status and API message only, never headers or tokens. */
export function safeError(error: unknown): string {
  // A database error carries the driver text: log only the fixed label of the place.
  if (error instanceof DbError) return `db_error what="${error.what}"${error.code === null ? "" : ` code=${error.code}`}`;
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
  try {
    const { data } = await gh.request("POST /repos/{template_owner}/{template_repo}/generate", {
      template_owner: p.templateOwner,
      template_repo: p.templateRepo,
      owner: p.owner,
      name: p.name,
      description: p.description,
      private: false,
    });
    return { repo: data, created: true };
  } catch (e) {
    // A parallel request (double click) or an earlier partial run created it first: 422 "name already exists".
    if (status(e) === 422) {
      const raced = await getRepo(gh, p.owner, p.name);
      if (raced) return { repo: raced, created: false };
    }
    throw e;
  }
}

/**
 * Generation is asynchronous: the default branch may appear a moment after the 201.
 * https://docs.github.com/en/rest/branches/branches#get-a-branch
 */
export async function waitForBranch(
  gh: Gh,
  owner: string,
  repo: string,
  branch: string,
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const { attempts = 10, delayMs = 1000, sleep = (ms) => new Promise<void>((r) => setTimeout(r, ms)) } = opts;
  for (let i = 0; i < attempts; i++) {
    try {
      await gh.request("GET /repos/{owner}/{repo}/branches/{branch}", { owner, repo, branch });
      return true;
    } catch (e) {
      if (status(e) !== 404) throw e;
    }
    if (i < attempts - 1) await sleep(delayMs);
  }
  return false;
}

/**
 * Id of the GitHub Actions app (slug "github-actions"), from GET /apps/github-actions:
 * https://docs.github.com/en/rest/apps/apps#get-an-app
 * Pinning the required check to this app stops another app from satisfying `grade` with a same-named check:
 * https://docs.github.com/en/rest/branches/branch-protection#update-branch-protection
 */
export const GITHUB_ACTIONS_APP_ID = 15368;

/**
 * Idempotent (PUT), also safe to run on an existing repository, e.g. from a script: protectMain(octokit, org, repo).
 * PR required; 1 approval, stale approvals dismissed on new commits; required check `grade` from GitHub Actions
 * (non-strict); applies to admins too.
 * Only `checks` is sent, not `contexts`: `contexts` is the deprecated form of the same list. octokit's types still
 * mark `contexts` as required, hence the cast.
 */
export async function protectMain(gh: Gh, owner: string, repo: string, checkContext = "grade") {
  const requiredStatusChecks = {
    strict: false,
    checks: [{ context: checkContext, app_id: GITHUB_ACTIONS_APP_ID }],
  } as unknown as { strict: boolean; contexts: string[] };
  return (
    await gh.request("PUT /repos/{owner}/{repo}/branches/{branch}/protection", {
      owner,
      repo,
      branch: "main",
      required_status_checks: requiredStatusChecks,
      enforce_admins: true,
      required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true },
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

export type InviteState = "pending" | "expired" | "accepted" | "none";

/** Identify the invitee by the stable GitHub id (preferred); a plain string matches by login (P1 scripts). */
export type Invitee = string | { id: number; login: string };

/**
 * Invitation state via API. The invitation list is read through all pages (paginate follows Link headers):
 * https://docs.github.com/en/rest/collaborators/invitations#list-repository-invitations
 * An invitation with `expired: true` is "expired"; a listed one otherwise is "pending". Not listed:
 * a collaborator (204) is "accepted", 404 means "none" (expired and removed, or declined):
 * https://docs.github.com/en/rest/collaborators/collaborators#check-if-a-user-is-a-repository-collaborator
 */
export async function getInviteState(gh: Gh, owner: string, repo: string, invitee: Invitee) {
  const login = typeof invitee === "string" ? invitee : invitee.login;
  const invitations = await gh.paginate("GET /repos/{owner}/{repo}/invitations", { owner, repo, per_page: 100 });
  const found = invitations.find((i) =>
    typeof invitee === "string"
      ? i.invitee?.login?.toLowerCase() === invitee.toLowerCase()
      : Number(i.invitee?.id) === invitee.id,
  );
  if (found) {
    const state: InviteState = found.expired === true ? "expired" : "pending";
    return { state, permissions: found.permissions, invitationId: found.id };
  }
  try {
    await gh.request("GET /repos/{owner}/{repo}/collaborators/{username}", { owner, repo, username: login });
    return { state: "accepted" as InviteState };
  } catch (e) {
    if (status(e) === 404) return { state: "none" as InviteState };
    throw e;
  }
}
