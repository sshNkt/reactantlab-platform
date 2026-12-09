import { randomBytes } from "node:crypto"
import { resolveTemplateIds, revokeAndArchive } from "@/lib/account/repo-access"
import { logError } from "@/lib/tickets/errors"
import {
  generateFromTemplate,
  getRepo,
  inviteCollaborator,
  protectMain,
  waitForBranch,
  type InstallationClient,
} from "@/lib/github/server"

export type InviteStatus = "pending" | "accepted" | "expired"

/** A sprint run row. `repo_id` is null while setup is incomplete (name reserved, repo not finished). */
export type RunRecord = {
  id: string
  repo: string | null
  repo_id: number | null
  invite_status: InviteStatus
  invited_at: string | null
  invite_checked_at: string | null
}
/** A fully set up run: repository exists, is protected and the user is invited. */
export type RunView = {
  id: string
  repo: string
  repo_id: number
  invite_status: InviteStatus
  invited_at: string | null
  invite_checked_at: string | null
}

export type SprintInfo = { id: string; projectName: string; templateRepo: string }

/** Persistence needed to start a project. The Supabase implementation lives in ./store.ts. */
export type StartStore = {
  /** RL-16: `deletion_started_at` set = the account is being deleted; `github_id` is needed to take access away again. */
  getUser(userId: string): Promise<{ github_login: string; access_status: string; github_id?: number; deletion_started_at?: string | null } | null>
  getSprint(): Promise<SprintInfo | null>
  /** RL-17: access to a repository of this user was taken away (a sprint run carries `access_revoked_at`). Nothing is invited or created for such a user. */
  hasRevokedAccess(userId: string): Promise<boolean>
  findRun(userId: string, sprintId: string): Promise<RunRecord | null>
  /**
   * Reserve the repository name by inserting the run (unique on user_id + sprint_id). If this user already
   * has a run for the sprint, that run is returned. `conflict`: the name belongs to another user.
   */
  reserveRun(row: { user_id: string; sprint_id: string; repo: string }): Promise<{ run: RunRecord } | { conflict: true }>
  /** Marks setup as finished: stores the GitHub repo id and the invite status. */
  completeRun(userId: string, runId: string, data: { repo_id: number; invite_status: InviteStatus; invited_at: string }): Promise<RunView>
  /** The invite belongs to the repository, so every run of this user with this repo is updated. */
  setInviteStatus(userId: string, repoId: number, status: InviteStatus, opts?: { invitedAt?: string }): Promise<void>
  /** Records that GitHub was asked about the invite (throttle for the /app check). */
  touchInviteChecked(userId: string, repoId: number, at: string): Promise<void>
}

export type StartResult =
  | { ok: true; run: RunView; created: boolean }
  | { ok: false; reason: "forbidden" | "unavailable" | "failed" }

export type StartDeps = {
  store: StartStore
  getGh: () => Promise<InstallationClient>
  org: string
  waitForMain?: typeof waitForBranch
  randomSuffix?: () => string
  /**
   * Creates the ticket runs of the sprint run (first ticket open, the rest locked) and the "Sprint N started" feed line.
   * Idempotent, so it also runs for a run that was set up earlier (catch-up). A failure here does not fail the start:
   * the loop creates missing ticket runs again when the first event or screen needs them.
   */
  ensureTicketRuns?: (runId: string) => Promise<void>
}

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
/** The required status check: job name of the template's grade workflow (verified in P1). */
const REQUIRED_CHECK = "grade"
const NAME_ATTEMPTS = 5

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

/** Used only when the name is chosen (first start). Afterwards the stored name is the source of truth. */
export function baseRepoName(projectName: string, githubLogin: string): string {
  return `${slug(projectName)}-${githubLogin.toLowerCase()}`
}

/** RL-16: the user exists and the deletion mark is not set. A failed read throws (the start fails, nothing is guessed). */
export async function isUserLive(store: Pick<StartStore, "getUser">, userId: string): Promise<boolean> {
  const user = await store.getUser(userId)
  return user !== null && !user.deletion_started_at
}

const defaultSuffix = () => randomBytes(3).toString("hex").slice(0, 4)

export function toRunView(run: RunRecord): RunView | null {
  return run.repo && run.repo_id !== null ? { ...run, repo: run.repo, repo_id: run.repo_id } : null
}

/**
 * The collaborator PUT answers 201 (invitation created) or 204 (already a collaborator). Anything else is
 * not confirmed by the docs, so it is an error (details go to the log by the caller), never a guess.
 * https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator
 */
export function inviteStatusFromResponse(httpStatus: number): InviteStatus {
  const code = Number(httpStatus)
  if (code === 204) return "accepted"
  if (code === 201) return "pending"
  throw new Error(`unexpected status ${code} from the collaborator invite`)
}

export function splitRepo(fullName: string): [string, string] | null {
  const [owner, name, ...rest] = fullName.split("/")
  return owner && name && rest.length === 0 ? [owner, name] : null
}

/**
 * Picks a free name and reserves it in the database before anything is created on GitHub.
 * A name is reserved only if GitHub has no repository with it right now, and the database refuses a name
 * that another user's run holds. So once a run row holds a name, an existing repository of that name is
 * this run's own half-finished one, not someone else's.
 */
async function reserve(deps: StartDeps, gh: InstallationClient, userId: string, sprintId: string, base: string) {
  const suffix = deps.randomSuffix ?? defaultSuffix
  for (let i = 0; i < NAME_ATTEMPTS; i++) {
    const candidate = i === 0 ? base : `${base}-${suffix()}`
    if (await getRepo(gh, deps.org, candidate)) continue
    const result = await deps.store.reserveRun({ user_id: userId, sprint_id: sprintId, repo: `${deps.org}/${candidate}` })
    if ("run" in result) return result.run
  }
  return null
}

async function prepareTickets(deps: StartDeps, runId: string): Promise<void> {
  try {
    await deps.ensureTicketRuns?.(runId)
  } catch (error) {
    logError("start project: ticket runs not created", error, "projects")
  }
}

/**
 * Order: validate -> finished run? return it -> reserve a name (run row, repo_id null) -> create the repo
 * from the template -> wait for main -> protect main -> invite -> store repo_id + invite status (completes
 * the run). Every step tolerates a repeat, and the stored name is reused, so pressing the button again
 * after any failure (or twice at once) finishes the same repository.
 */
export async function startProject(userId: string, deps: StartDeps): Promise<StartResult> {
  const { store, org } = deps
  /** Set once the repository exists: lets the general catch take access away when the user was deleted meanwhile (RL-16). */
  let compensateRepo: (() => Promise<void>) | null = null
  try {
    const user = await store.getUser(userId)
    // Re-checked on the server: the button is hidden for waiting users, but the action is callable directly.
    if (!user || user.access_status !== "active" || user.deletion_started_at) return { ok: false, reason: "forbidden" }
    if (!GITHUB_LOGIN.test(user.github_login)) {
      console.error("[projects] start project: unexpected github_login format")
      return { ok: false, reason: "failed" }
    }

    // RL-17: access was taken away (workflow incident): no new repository, no new invitation, no new run, whatever the state of the run.
    if (await store.hasRevokedAccess(userId)) return { ok: false, reason: "forbidden" }

    const sprint = await store.getSprint()
    if (!sprint) {
      console.error("[projects] start project: sprint 1 of Slotly is not seeded")
      return { ok: false, reason: "unavailable" }
    }

    let run = await store.findRun(userId, sprint.id)
    const done = run ? toRunView(run) : null
    if (done) {
      await prepareTickets(deps, done.id)
      return { ok: true, run: done, created: false }
    }

    const gh = await deps.getGh()
    if (!run) {
      run = await reserve(deps, gh, userId, sprint.id, baseRepoName(sprint.projectName, user.github_login))
      if (!run) {
        console.error("[projects] start project: no free repository name")
        return { ok: false, reason: "failed" }
      }
      const finished = toRunView(run)
      if (finished) {
        await prepareTickets(deps, finished.id)
        return { ok: true, run: finished, created: false }
      }
    }

    const parts = run.repo ? splitRepo(run.repo) : null
    if (!parts) {
      console.error("[projects] start project: reserved run has no valid repository name")
      return { ok: false, reason: "failed" }
    }
    const [owner, name] = parts
    // RL-16: the account may have been marked while the name was chosen: nothing is created for it.
    if (!(await isUserLive(store, userId))) return { ok: false, reason: "forbidden" }

    /** The user disappeared or was marked after the repository existed: take the access away again and archive (same function as the deletion). */
    const compensate = async (repoId: number | null): Promise<void> => {
      if (typeof user.github_id !== "number") {
        console.error("[projects] start project: user gone, cannot take access away (no github id)")
        return
      }
      try {
        const templateIds = await resolveTemplateIds(gh, org, [sprint.templateRepo])
        await revokeAndArchive({ gh, org, templateRepos: [sprint.templateRepo], templateIds }, { repo: run.repo as string, repoId }, user.github_id)
        console.info("[projects] start project: user gone, repository archived")
      } catch (error) {
        logError("start project compensation failed", error, "projects")
      }
    }

    const { repo, created } = await generateFromTemplate(gh, {
      templateOwner: org,
      templateRepo: sprint.templateRepo,
      owner,
      name,
      description: `${sprint.projectName} sprint repository`,
    })
    // Only a repository that already existed needs the check (the 201 response may omit template_repository):
    // it is ours only if it came from our template (the name was free when it was reserved).
    if (!created) {
      const from = repo.template_repository?.full_name?.toLowerCase()
      if (from !== `${org}/${sprint.templateRepo}`.toLowerCase()) {
        console.error(`[projects] start project: run=${run.id} repository exists but was not created from the template`)
        return { ok: false, reason: "failed" }
      }
    }

    compensateRepo = () => compensate(Number(repo.id))
    const hasMain = await (deps.waitForMain ?? waitForBranch)(gh, owner, name, "main")
    if (!hasMain) {
      console.error(`[projects] start project: run=${run.id} branch main did not appear in the repository`)
      return { ok: false, reason: "failed" }
    }
    await protectMain(gh, owner, name, REQUIRED_CHECK)

    // RL-16: re-read right before the invitation, the step that gives access.
    if (!(await isUserLive(store, userId))) {
      await compensate(Number(repo.id))
      return { ok: false, reason: "forbidden" }
    }
    const invite = await inviteCollaborator(gh, owner, name, user.github_login)
    const invite_status = inviteStatusFromResponse(invite.httpStatus)

    let completed: RunView
    try {
      completed = await store.completeRun(userId, run.id, {
        repo_id: Number(repo.id),
        invite_status,
        invited_at: new Date().toISOString(),
      })
    } catch (error) {
      // The run row may be gone with the deleted user.
      if (!(await isUserLive(store, userId).catch(() => true))) {
        await compensate(Number(repo.id))
        return { ok: false, reason: "forbidden" }
      }
      throw error
    }
    if (!(await isUserLive(store, userId).catch(() => true))) {
      await compensate(Number(repo.id))
      return { ok: false, reason: "forbidden" }
    }
    await prepareTickets(deps, completed.id)
    return { ok: true, run: completed, created }
  } catch (error) {
    // RL-16: any error after the user was deleted (for example the 403 of a repository the deletion archived) is not a failed start.
    if (!(await isUserLive(store, userId).catch(() => true))) {
      await compensateRepo?.()
      console.info("[projects] start project: user gone, skipped")
      return { ok: false, reason: "forbidden" }
    }
    logError("start project failed", error, "projects")
    return { ok: false, reason: "failed" }
  }
}
