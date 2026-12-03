import { getRepo } from "@/lib/github/repos"
import type { InstallationClient } from "@/lib/github/client"
import { toRateLimit } from "@/lib/tickets/errors"

type Gh = InstallationClient

/** A repository of a run: the stored name and, once the setup finished, the GitHub id. */
export type RepoTarget = { repo: string; repoId: number | null }

export type RepoOutcome =
  /** Access removed (or there was none) and the repository is archived. `id` is the GitHub id that was confirmed. */
  | { status: "done"; id: number }
  /** Not ours to touch (other owner, the template itself) or not there (404). */
  | { status: "skipped"; code: "not_found" | "foreign_owner" | "is_template" | "bad_name" }
  /** The repository exists but is not what the run says. The deletion stops for the owner to look at. */
  | { status: "mismatch"; code: "id_mismatch"; id: number }

export type RepoAccessDeps = {
  gh: Gh
  org: string
  /** `projects.template_repo` values (names without the owner). */
  templateRepos: readonly string[]
  /** GitHub ids of those template repositories (`resolveTemplateIds`, once per deletion). A repository with such an id is never touched. */
  templateIds: readonly number[]
  /** Called before an unarchive (the cron stops starting one when the time budget is nearly gone). */
  canUnarchive?: () => boolean
}

/** A write that cannot start because the budget ran out. */
export class BudgetExhaustedError extends Error {
  constructor() {
    super("budget exhausted")
    this.name = "BudgetExhaustedError"
  }
}

/**
 * GitHub ids of the template repositories (read once per deletion; a template that is not found is skipped).
 * https://docs.github.com/en/rest/repos/repos#get-a-repository
 */
export async function resolveTemplateIds(gh: Gh, org: string, names: readonly string[]): Promise<number[]> {
  const ids: number[] = []
  for (const name of names) {
    const repo = await getRepo(gh, org, name)
    if (repo) ids.push(Number(repo.id))
    else console.info("[account] template not found")
  }
  return ids
}

const statusOf = (e: unknown): number | undefined => {
  const n = typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : NaN
  return Number.isInteger(n) ? n : undefined
}

/** 403 that is not the rate limit: GitHub refuses a write to an archived repository this way. Never goes to the pause (toRateLimit tells them apart). */
export const isArchivedForbidden = (e: unknown): boolean => statusOf(e) === 403 && toRateLimit(e) === null

type RepoData = NonNullable<Awaited<ReturnType<typeof getRepo>>>

/**
 * The invitations and direct collaborators of the user (by the stable GitHub id, not the login), read through all pages.
 * https://docs.github.com/en/rest/collaborators/invitations#list-repository-invitations
 * https://docs.github.com/en/rest/collaborators/collaborators#list-repository-collaborators
 */
async function findAccess(gh: Gh, owner: string, repo: string, githubId: number) {
  const invitations = await gh.paginate("GET /repos/{owner}/{repo}/invitations", { owner, repo, per_page: 100 })
  const collaborators = await gh.paginate("GET /repos/{owner}/{repo}/collaborators", { owner, repo, affiliation: "direct", per_page: 100 })
  return {
    invitationIds: invitations.filter((i) => Number(i.invitee?.id) === githubId).map((i) => i.id),
    logins: collaborators.filter((c) => Number(c.id) === githubId).map((c) => c.login),
  }
}

const gone = (e: unknown): boolean => statusOf(e) === 404

/** https://docs.github.com/en/rest/collaborators/invitations#delete-a-repository-invitation ; 404 (already gone) counts as done. */
async function deleteInvitation(gh: Gh, owner: string, repo: string, invitationId: number): Promise<void> {
  try {
    await gh.request("DELETE /repos/{owner}/{repo}/invitations/{invitation_id}", { owner, repo, invitation_id: invitationId })
  } catch (e) {
    if (!gone(e)) throw e
  }
}

/** https://docs.github.com/en/rest/collaborators/collaborators#remove-a-repository-collaborator ; 404 counts as done. */
async function deleteCollaborator(gh: Gh, owner: string, repo: string, username: string): Promise<void> {
  try {
    await gh.request("DELETE /repos/{owner}/{repo}/collaborators/{username}", { owner, repo, username })
  } catch (e) {
    if (!gone(e)) throw e
  }
}

async function setArchived(gh: Gh, owner: string, repo: string, archived: boolean): Promise<void> {
  // https://docs.github.com/en/rest/repos/repos#update-a-repository
  await gh.request("PATCH /repos/{owner}/{repo}", { owner, repo, archived })
}

/**
 * RL-16 step 3 (also the compensation of a start that finished after the user was deleted): verifies that the repository is the user's
 * learning repository, takes the user's invitation and collaborator access away, archives it. Every part is idempotent.
 *  - checks: owner is GITHUB_ORG, the name and the GitHub id are not those of a template, and (id known) the id equals the stored one
 *    (`template_repository` is not relied on: a repository that was made from a template can lose that link);
 *  - not archived: invitations -> collaborators -> archive;
 *  - archived: if the user still has access (read works on archived repositories): unarchive -> remove -> archive; else nothing is changed.
 * A failure between unarchive and archive throws; a repeat sees an unarchived repository and takes the normal path.
 * 403 on a write: the repository was archived meanwhile (not the rate limit) - read it again and go on.
 */
export async function revokeAndArchive(deps: RepoAccessDeps, target: RepoTarget, githubId: number): Promise<RepoOutcome> {
  const { gh, org } = deps
  const parts = target.repo.split("/")
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { status: "skipped", code: "bad_name" }
  const [owner, name] = parts
  if (owner.toLowerCase() !== org.toLowerCase()) return { status: "skipped", code: "foreign_owner" }
  const templates = deps.templateRepos.map((t) => t.toLowerCase())
  if (templates.includes(name.toLowerCase())) return { status: "skipped", code: "is_template" }

  const read = async (): Promise<RepoData | null> => getRepo(gh, owner, name)
  let repo = await read()
  if (!repo) return { status: "skipped", code: "not_found" }
  if (String(repo.owner?.login ?? "").toLowerCase() !== org.toLowerCase()) return { status: "skipped", code: "foreign_owner" }
  if (templates.includes(String(repo.name).toLowerCase())) return { status: "skipped", code: "is_template" }
  const id = Number(repo.id)
  if (deps.templateIds.includes(id)) return { status: "skipped", code: "is_template" }
  if (target.repoId !== null && id !== target.repoId) return { status: "mismatch", code: "id_mismatch", id }

  const MAX_PASSES = 3
  /** True while the repository is unarchived by this call: any error before the archive puts it back. */
  let unarchivedByUs = false
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    try {
      if (repo.archived) {
        const access = await findAccess(gh, owner, name, githubId)
        if (access.invitationIds.length === 0 && access.logins.length === 0) return { status: "done", id }
        if (deps.canUnarchive && !deps.canUnarchive()) throw new BudgetExhaustedError()
        await setArchived(gh, owner, name, false)
        unarchivedByUs = true
      }
      const access = await findAccess(gh, owner, name, githubId)
      for (const invitationId of access.invitationIds) {
        await deleteInvitation(gh, owner, name, invitationId)
      }
      for (const login of access.logins) {
        await deleteCollaborator(gh, owner, name, login)
      }
      await setArchived(gh, owner, name, true)
      unarchivedByUs = false
      return { status: "done", id }
    } catch (e) {
      if (unarchivedByUs) {
        // We opened it: close it again before anything else (best effort; a failure here is left for the repeat, which sees it unarchived).
        unarchivedByUs = false
        await setArchived(gh, owner, name, true).catch(() => undefined)
      }
      if (!isArchivedForbidden(e) || pass === MAX_PASSES - 1) throw e
      const again = await read()
      if (!again) return { status: "skipped", code: "not_found" }
      repo = again
    }
  }
  return { status: "done", id }
}
