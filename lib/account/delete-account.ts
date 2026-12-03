import type { InstallationClient } from "@/lib/github/client"
import type { RatePause } from "@/lib/github/rate-pause"
import { codeText, toRateLimit } from "@/lib/tickets/errors"
import { BudgetExhaustedError, resolveTemplateIds, revokeAndArchive, type RepoOutcome, type RepoTarget } from "./repo-access"

/** Lease of the deletion (seconds): longer than one action / cron pass, short enough for "Try again". */
export const DELETION_LEASE_SECONDS = 180
/** A run whose repository id is still null this long after it was reserved is a dead start, not a running one (A3). */
export const YOUNG_RUN_MS = 15 * 60 * 1000

export type DeletionUser = {
  id: string
  github_id: number
  github_login: string
  deletion_started_at: string | null
  deletion_needs_owner_at: string | null
}
export type DeletionRun = { repo: string | null; repo_id: number | null; created_at: string }

/** Persistence of the deletion; the Supabase implementation is in ./store.ts. */
export type DeletionStore = {
  getUser(userId: string): Promise<DeletionUser | null>
  /** Sets `deletion_started_at` if it is not set. */
  markStarted(userId: string): Promise<void>
  /** Atomic lease; returns the token (the stored `deletion_claimed_at`) of this caller, null = another worker holds it. */
  claim(userId: string, leaseSeconds: number): Promise<string | null>
  /** Frees the lease with a delay (it ends about 60 s later, not at once), only for the owner of `token`. */
  release(userId: string, token: string, leaseSeconds: number): Promise<void>
  /** Sets `deletion_needs_owner_at` if it is not set; true when this call set it. */
  markNeedsOwner(userId: string): Promise<boolean>
  listRuns(userId: string): Promise<DeletionRun[]>
  templateRepos(): Promise<string[]>
  /** Blanks payload and repo name of the deliveries of these repository ids. */
  redactEvents(repoIds: number[]): Promise<void>
  /** `not_found` also counts as success for the caller. */
  deleteAuthUser(userId: string): Promise<"deleted" | "not_found">
  /** Explicit delete of `public.users` (cascades), used when the auth user was already gone. */
  deleteUserRow(userId: string): Promise<void>
}

export type DeleteDeps = {
  store: DeletionStore
  getGh: () => Promise<InstallationClient>
  org: string
  pause?: RatePause
  /** Ends the browser session of the user (local scope). A failure does not change the result. */
  signOut?: () => Promise<void>
  now?: () => Date
  canUnarchive?: () => boolean
  /** False when the time budget of the caller is gone: checked before every repository. */
  hasTime?: () => boolean
}

export type DeleteResult =
  /** Done (auth user and rows gone). */
  | { status: "deleted" }
  /** Typed login does not match, or a retry without the mark. */
  | { status: "mismatch" }
  /** Another worker holds the lease, a start is still running, or the owner has to look at it: "we're still deleting". */
  | { status: "pending" }
  | { status: "failed" }

const log = (line: string) => console.info(`[account] ${line}`)

const sameLogin = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

function targetsOf(runs: DeletionRun[]): RepoTarget[] {
  const byName = new Map<string, RepoTarget>()
  for (const r of runs) {
    if (!r.repo) continue
    const key = r.repo.toLowerCase()
    const known = byName.get(key)
    byName.set(key, { repo: r.repo, repoId: known?.repoId ?? r.repo_id })
  }
  return [...byName.values()]
}

type Pass = { ids: number[]; mismatch: string | null }
type Templates = { names: string[]; ids: number[] }

/** Step 3 over all repositories. A mismatch stops the pass (the owner decides); any other error is thrown. `finish`: no budget checks (the tail). */
async function passOverRepos(deps: DeleteDeps, targets: RepoTarget[], githubId: number, templates: Templates, gh: InstallationClient, finish = false): Promise<Pass> {
  const ids: number[] = []
  for (const target of targets) {
    if (!finish && deps.hasTime && !deps.hasTime()) throw new BudgetExhaustedError()
    const outcome: RepoOutcome = await revokeAndArchive(
      { gh, org: deps.org, templateRepos: templates.names, templateIds: templates.ids, canUnarchive: finish ? undefined : deps.canUnarchive },
      target,
      githubId,
    )
    if (outcome.status === "done") ids.push(outcome.id)
    else if (outcome.status === "mismatch") return { ids: [...ids, outcome.id], mismatch: outcome.code }
    else log(`repo skipped reason=${outcome.code}`)
  }
  return { ids, mismatch: null }
}

/**
 * RL-16: deletes an account. Entry for the settings action (`confirmLogin` given), for "Try again" (no login: the mark must already
 * be there, the confirmation was given before) and for the cron (same as "Try again").
 * Steps (each idempotent; a repeat starts over): 1 mark -> 2 collect repositories -> 3 per repository: check, take access away, archive ->
 * 4 blank event payloads -> 5 delete the auth user (cascade) -> 6 step 3 again for every repository (a start or an invite that raced) ->
 * 7 blank payloads again, end the session. A failure before 5 is `failed` (the mark stands, the cron finishes); after 5 the result is
 * always `deleted`. Logs carry labels and codes only: no login, email or repository name.
 * Docs: https://supabase.com/docs/reference/javascript/auth-admin-deleteuser https://supabase.com/docs/reference/javascript/auth-signout
 */
export async function deleteAccount(userId: string, input: { confirmLogin?: string }, deps: DeleteDeps): Promise<DeleteResult> {
  const { store } = deps
  const now = (deps.now ?? (() => new Date()))()
  const user = await store.getUser(userId)
  if (!user) return input.confirmLogin === undefined ? { status: "deleted" } : { status: "mismatch" }
  if (input.confirmLogin === undefined) {
    if (user.deletion_started_at === null) return { status: "mismatch" }
  } else if (!sameLogin(input.confirmLogin, user.github_login)) {
    return { status: "mismatch" }
  }

  // The owner has to look at it (repository mismatch): neither the user's "Try again" nor the cron touches GitHub again.
  if (user.deletion_needs_owner_at !== null) return { status: "pending" }

  await store.markStarted(userId)
  const token = await store.claim(userId, DELETION_LEASE_SECONDS)
  if (token === null) {
    log("deletion busy")
    return { status: "pending" }
  }
  /** After a failure or a wait the lease ends about 60 s later (a double click does not start a second pass). */
  const release = () => store.release(userId, token, DELETION_LEASE_SECONDS).catch(() => undefined)

  let step = "runs"
  try {
    const runs = await store.listRuns(userId)
    const targets = targetsOf(runs)
    // A start of this user may still create or invite: nothing is done (not even on GitHub) until it has finished or is old enough to be
    // dead; the start compensates itself when it sees the mark.
    if (runs.some((r) => r.repo_id === null && now.getTime() - Date.parse(r.created_at) < YOUNG_RUN_MS)) {
      log("deletion waits: start running")
      await release()
      return { status: "pending" }
    }
    const knownIds = runs.map((r) => r.repo_id).filter((v): v is number => v !== null)
    let gh: InstallationClient | null = null
    let templates: Templates = { names: [], ids: [] }

    if (targets.length > 0) {
      step = "github"
      if (await deps.pause?.isPaused()) {
        log("deletion waits: github paused")
        await release()
        return { status: "failed" }
      }
      gh = await deps.getGh()
      const names = await store.templateRepos()
      templates = { names, ids: await resolveTemplateIds(gh, deps.org, names) }
      const pass = await passOverRepos(deps, targets, user.github_id, templates, gh)
      knownIds.push(...pass.ids)
      if (pass.mismatch !== null) {
        // The deletion stops here and does not repeat by itself: one line for the owner.
        if (await store.markNeedsOwner(userId)) console.warn(`[account] deletion needs owner reason=${pass.mismatch}`)
        await release()
        return { status: "pending" }
      }
    }

    step = "events"
    await store.redactEvents(knownIds)

    step = "auth"
    const removed = await store.deleteAuthUser(userId)
    if (removed === "not_found") await store.deleteUserRow(userId)

    await finishTail(deps, targets, user.github_id, gh, templates, knownIds)
    return { status: "deleted" }
  } catch (error) {
    if (error instanceof BudgetExhaustedError) {
      // The cron ran out of time: not a failure, the next sweep goes on.
      log(`deletion waits: budget at=${step}`)
      await release()
      return { status: "pending" }
    }
    const limit = toRateLimit(error)
    if (limit) await deps.pause?.remember(limit)
    console.error(`[account] deletion failed at=${step} ${codeText(error)}`)
    await release()
    return { status: "failed" }
  }
}

/** Steps 6-7 after the auth user is gone: never throws (the cron cannot find the user any more). */
async function finishTail(deps: DeleteDeps, targets: RepoTarget[], githubId: number, ghIn: InstallationClient | null, templates: Templates, knownIds: number[]) {
  const ids = [...knownIds]
  try {
    if (targets.length > 0) {
      const gh = ghIn ?? (await deps.getGh())
      // Without the budget guards: once the auth user is gone nobody can come back for this, so it is brought to the end.
      const pass = await passOverRepos(deps, targets, githubId, templates, gh, true)
      ids.push(...pass.ids)
    }
  } catch (error) {
    const limit = toRateLimit(error)
    if (limit) await deps.pause?.remember(limit).catch(() => undefined)
    console.error(`[account] tail failed at=repos ${codeText(error)}`)
  }
  try {
    await deps.store.redactEvents(ids)
  } catch (error) {
    console.error(`[account] tail failed at=events ${codeText(error)}`)
  }
  try {
    await deps.signOut?.()
  } catch {
    log("sign out after deletion failed")
  }
}
