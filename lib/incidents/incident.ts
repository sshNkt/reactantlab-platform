import { toRateLimit } from "@/lib/tickets/errors"
import { int, obj, str, type Obj } from "@/lib/tickets/payload"
import { compareGradeFile } from "./grade-file"
import { logFailure } from "./log"
import { buildIncidentMessage } from "./message"
import { classifyRunPath } from "./path"
import { revokeAttempt, sendRevokedNote, type RevokeAttempt } from "./revoke"
import { pickFairly } from "./select"
import { TELEGRAM_TIMEOUT_MS } from "./telegram"
import { isRevokable, type IncidentDeps, type IncidentKind, type IncidentOwner, type RecentCounts } from "./types"

/** workflow_run actions that record an incident: `requested` is the first sign of a run, `completed` is the safety net (the unique key stops a repeat). */
const RECORD_ACTIONS = ["requested", "completed"]

/** null = not an incident (the grade workflow, or no usable path). https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (`path`) */
export function classifyRun(run: Obj): IncidentKind | null {
  const path = str(run.path)
  if (path === null) return null
  const kind = classifyRunPath(path, str(run.head_branch))
  // `check` (a branch that looks like a file name) needs GitHub: here it counts as not grade (the handler resolves it, `resolveCheckedPath`).
  return kind === "grade" ? null : kind === "github_run" ? "github_run" : "foreign_workflow"
}

/** The window of the limits below (a sliding hour). */
export const INCIDENT_LIMIT_WINDOW_MS = 60 * 60 * 1000
/**
 * Message limit (audit S1): at most this many messages per repository in the window, for every kind except `github_run` (it has its own
 * limit of one per day in `repo_incident_record`). Counted apart for `by_student` true and false, so a stranger's runs (a fork PR) cannot
 * silence the message about a run of the student in the same repository. Over the limit the row is kept and marked `suppressed_at`.
 */
export const INCIDENT_MESSAGES_PER_HOUR = 3
/** Row limit (audit S1): when the repository already has this many rows (any kind) in the window, a new run is not recorded at all. Apart for `by_student` too. */
export const INCIDENT_ROWS_PER_HOUR = 50

/** A message about one incident: the third (last) message of the hour says that the next ones are suppressed. */
async function isLastMessage(deps: IncidentDeps, c: { repo_id: number; by_student: boolean; kind: IncidentKind }): Promise<boolean> {
  if (c.kind === "github_run") return false
  try {
    const since = (deps.now ?? Date.now)() - INCIDENT_LIMIT_WINDOW_MS
    return (await deps.store.countNotified(c.repo_id, c.by_student, since, INCIDENT_MESSAGES_PER_HOUR)) + 1 >= INCIDENT_MESSAGES_PER_HOUR
  } catch (error) {
    logFailure("notified count failed", error)
    return false
  }
}

/**
 * Sends the message of one incident and marks it notified. Not configured: one log line, nothing sent, nothing marked (a later
 * cron sends it once the variables exist). A failure is logged and returned as false; it never throws.
 */
export async function notifyIncident(deps: IncidentDeps, id: string): Promise<boolean> {
  try {
    if (!deps.notifier.configured()) {
      console.info("[incidents] telegram not configured, no message sent")
      return false
    }
    const context = await deps.store.getNotifyContext(id)
    if (context === null) return false
    const last = await isLastMessage(deps, context)
    await deps.notifier.send(buildIncidentMessage(context, { last, accessConfigured: deps.access !== undefined }))
    await deps.store.markNotified(id)
    return true
  } catch (error) {
    logFailure("notify failed", error)
    return false
  }
}

/** What the handler needs of a `workflow_run` payload. */
type RunInfo = {
  repoId: number
  repoFullName: string | null
  runId: number
  path: string
  event: string | null
  headSha: string | null
  headBranch: string | null
  headRepoId: number | null
  actorId: number | null
  actorLogin: string | null
  /** `triggering_actor.id`: who pressed re-run (or the actor); null = the payload has none. */
  triggeringActorId: number | null
}

function readRun(payload: Obj): RunInfo | null {
  const repository = obj(payload.repository)
  const run = obj(payload.workflow_run)
  const repoId = int(repository.id)
  const runId = int(run.id)
  const path = str(run.path)
  if (repoId === null || runId === null || path === null) return null
  const actor = obj(run.actor)
  return {
    repoId,
    repoFullName: str(repository.full_name),
    runId,
    path,
    event: str(run.event),
    headSha: str(run.head_sha),
    headBranch: str(run.head_branch),
    headRepoId: int(obj(run.head_repository).id),
    actorId: int(actor.id),
    actorLogin: str(actor.login),
    triggeringActorId: int(obj(run.triggering_actor).id),
  }
}

/**
 * "The student's own run": the run is from the student's own repository (`head_repository.id` = the repository of the sprint run), `actor` is the
 * student AND `triggering_actor` is absent or the student too. `actor` is the user who started the run the first time (a re-run keeps it);
 * `triggering_actor` is who started THIS attempt: a stranger who re-runs an old run of the student must not take the student's access away.
 * A fork run never counts, so it never takes access away.
 * https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (actor, triggering_actor, run_attempt, head_repository).
 * Whether `triggering_actor` is present on every delivery and what it holds for a re-run is a live check (docs/ops/org-protection.md).
 */
const startedByStudent = (run: RunInfo, owner: IncidentOwner): boolean =>
  run.headRepoId === run.repoId && run.actorId === owner.github_id && (run.triggeringActorId === null || run.triggeringActorId === owner.github_id)

/**
 * The short "access revoked" message is due when THIS call took access away (`done`), or when the marks were completed now for OTHER rows (`own` = how many
 * of the marked rows are the incident of the caller itself, 0 or 1) that the owner was told about as "not revoked yet" or that are suppressed
 * (`needsNote`, also with `already`: a mark that stopped halfway earlier). The rows get `revoked_at` once, so a later call has nothing to mark: one
 * message per repository. A failure of the send is not repeated: that needs a state to keep, i.e. a migration.
 */
const revokedNoteDue = (attempt: RevokeAttempt, own: number): boolean => attempt.result === "done" || (attempt.needsNote && attempt.marked > own)

/** The run comes from another repository than the one that got the event (`head_repository.id` differs); an unknown head repository is not a fork. */
const isForkRun = (run: RunInfo): boolean => run.headRepoId !== null && run.headRepoId !== run.repoId

const RECORD_ATTEMPTS = 3
const RECORD_RETRY_MS = 250
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The record is written with a few tries (a short database trouble must not lose an incident); the last error is thrown. */
async function recordWithRetry(deps: IncidentDeps, incident: Parameters<IncidentDeps["store"]["record"]>[0]) {
  const wait = deps.retryDelayMs ?? RECORD_RETRY_MS
  for (let attempt = 1; ; attempt++) {
    try {
      return await deps.store.record(incident)
    } catch (error) {
      if (attempt >= RECORD_ATTEMPTS) throw error
      logFailure(`record failed, try ${attempt}`, error)
      if (wait > 0) await sleep(wait * attempt)
    }
  }
}

/**
 * Records one incident, takes access away when the run is the student's own AND the incident is recorded for the first time, then tells the owner
 * (the message states what really happened). A repeated delivery of the same run (a re-run of an old run, a GitHub repeat) never starts a revoke:
 * what a first try left undone (a pause, a failure) is finished only by the cron, and only for rows younger than REVOKE_SWEEP_MAX_AGE_MS.
 * Throws only when the record itself could not be written (after the tries): the webhook frees the claim then, so a redelivery can record it.
 * `notifyOnly`: the path is ambiguous, so the run is recorded as not started by the student (a notice, no revoke).
 * The decision to take access away does not depend on the limits: over the row limit the run is not recorded, but access is still taken away.
 */
async function processIncident(deps: IncidentDeps, run: RunInfo, kind: IncidentKind, owner: IncidentOwner, action: string, notifyOnly = false): Promise<void> {
  const byStudent = !notifyOnly && startedByStudent(run, owner)
  const revokable = isRevokable({ kind, by_student: byStudent })
  // The count and the write are not one transaction (no SQL change): runs that arrive at the same moment all see the same count, so a burst
  // can pass the limits (see docs/ops/org-protection.md). The count is read BEFORE the row is written and only the new row is suppressed.
  // A failed count lets the incident through (record and tell).
  const recent = await countRecent(deps, run.repoId, byStudent)
  if (recent !== null && recent.rows >= INCIDENT_ROWS_PER_HOUR) {
    console.warn(`[incidents] row limit reached, run not recorded: rows=${recent.rows} limit=${INCIDENT_ROWS_PER_HOUR}`)
    // Not recorded, so "first time" cannot be told: the revoke is tried (the bucket of the student is full, which a real revoke has long answered).
    if (revokable && revokedNoteDue(await revokeAttempt(deps, run.repoId, owner), 0)) await sendRevokedNote(deps, owner, run.repoId)
    return
  }
  const recorded = await recordWithRetry(deps, { user_id: owner.user_id, repo_id: run.repoId, run_id: run.runId, path: run.path, event: run.event, kind, by_student: byStudent })
  let suppressed = recorded.suppressed
  try {
    if (recorded.created && !suppressed && recorded.id !== null && kind !== "github_run" && recent !== null && recent.messages >= INCIDENT_MESSAGES_PER_HOUR) {
      await deps.store.suppress(recorded.id)
      suppressed = true
    }
  } catch (error) {
    logFailure("suppress failed", error)
  }
  console.info(`[incidents] workflow_run ${action}: kind=${kind} created=${recorded.created} suppressed=${suppressed}`)
  // The incident message says what happened to the access (it is built after the revoke). When this incident sends no message of its own
  // (suppressed over the limit) a real revoke ("done") is told by the short message, so the owner always learns of a revoke.
  const tells = recorded.created && !suppressed && recorded.id !== null
  const attempt = recorded.created && revokable ? await revokeAttempt(deps, run.repoId, owner) : null
  if (attempt !== null && !tells && revokedNoteDue(attempt, 1)) await sendRevokedNote(deps, owner, run.repoId)
  if (tells && recorded.id !== null) await notifyIncident(deps, recorded.id)
}

/**
 * grade.yml of the run's commit against grade.yml on main of the same repository (any event: a pull request, a push or a dispatch of a changed file
 * from a branch without a PR). A run from a fork is compared too: its file is read through the BASE repository by the sha of the fork (a live check);
 * the difference is a notice only (`startedByStudent` is false for a fork), access is never taken away for it.
 * A run started by OUR App (Kai's PR) is never an incident. In the pause nothing is asked of GitHub; the `completed` delivery is the second try.
 * It never throws and never changes the grading: any failure (404, 403, a limit, the database) is logged with a code and the run goes on.
 */
async function handleGradeRun(deps: IncidentDeps, run: RunInfo, action: string): Promise<void> {
  try {
    if (!deps.github || run.headSha === null) return
    // A fork is compared once, on `requested` (its commit is fixed; `completed` would ask GitHub again for the same answer).
    if (isForkRun(run) && action !== "requested") return
    const owner = await deps.store.findOwner(run.repoId)
    if (owner === null) return
    const repoName = run.repoFullName ?? owner.repo
    if (repoName === null) return
    if (deps.isOurBot && (await deps.isOurBot({ id: run.actorId, login: run.actorLogin }))) return
    if (await deps.pause?.isPaused()) {
      console.info("[incidents] grade.yml not compared: GitHub paused after the rate limit")
      return
    }
    const state = await compareGradeFile(deps.github, repoName, run.headSha)
    if (state === "changed") await processIncident(deps, run, "modified_grade", owner, action)
  } catch (error) {
    const limit = toRateLimit(error)
    if (limit) await deps.pause?.remember(limit)
    logFailure("grade.yml check failed", error)
  }
}

/**
 * The one path the name cannot settle: `grade.yml@x.yml` with the branch of the run called `x.yml`. It is grade.yml at that branch, unless a file called
 * literally `grade.yml@x.yml` exists in `.github/workflows/` at the commit of the run: one read of Contents (the path of the run IS that file name).
 * https://docs.github.com/en/rest/repos/contents#get-repository-content (a missing file answers 404 = `null`).
 *  - the file exists: foreign (the usual rules, access is taken away for the student's own run);
 *  - no such file: grade;
 *  - the answer cannot be had (no GitHub, no sha, a run from a fork whose commit the base repository may not find, the pause, any error): `ambiguous` =
 *    recorded and told to the owner as a notice, access is not taken away (never silent, never a revoke on a guess). A rate limit is saved as a pause.
 */
async function resolveCheckedPath(deps: IncidentDeps, run: RunInfo): Promise<"grade" | "foreign" | "ambiguous"> {
  try {
    if (!deps.github || run.headSha === null || isForkRun(run)) return "ambiguous"
    const owner = await deps.store.findOwner(run.repoId)
    const repoName = run.repoFullName ?? owner?.repo ?? null
    if (repoName === null) return "ambiguous"
    if (await deps.pause?.isPaused()) return "ambiguous"
    return (await deps.github.fileBlobSha(repoName, run.path, run.headSha)) === null ? "grade" : "foreign"
  } catch (error) {
    const limit = toRateLimit(error)
    if (limit) await deps.pause?.remember(limit)
    logFailure("workflow file check failed", error)
    return "ambiguous"
  }
}

/**
 * RL-17: the webhook step for `workflow_run`. A run of a workflow other than grade.yml in a repository of any sprint run (finished ones and a
 * student between sprints included) is recorded once; if the student started it from their own repository access is taken away; the owner is told.
 * A grade.yml run is compared with main (`handleGradeRun`). It runs before the pause after the GitHub rate limit; the record and the message need no GitHub.
 * A failure of the record of another workflow is thrown (the claim of the delivery is freed); every other failure is logged with a code
 * (no payload, no login, no repository name) and the normal handling of the event goes on.
 */
export async function handleWorkflowIncident(deps: IncidentDeps, action: string | null, payload: Obj): Promise<void> {
  if (action === null || !RECORD_ACTIONS.includes(action)) return
  const run = readRun(payload)
  if (run === null) return
  const first = classifyRunPath(run.path, run.headBranch)
  const pathKind = first === "check" ? await resolveCheckedPath(deps, run) : first
  if (pathKind === "grade") return handleGradeRun(deps, run, action)
  const kind: IncidentKind = pathKind === "github_run" ? "github_run" : "foreign_workflow"
  const owner = await deps.store.findOwner(run.repoId)
  // An unknown repository (or a user whose deletion was confirmed) is ignored, as every other event of it.
  if (owner === null) return
  await processIncident(deps, run, kind, owner, action, pathKind === "ambiguous")
}

/** Null when the count failed (logged with a code): the caller goes on without limits. */
async function countRecent(deps: IncidentDeps, repoId: number, byStudent: boolean): Promise<RecentCounts | null> {
  try {
    const since = (deps.now ?? Date.now)() - INCIDENT_LIMIT_WINDOW_MS
    return await deps.store.countRecent(repoId, byStudent, since, INCIDENT_ROWS_PER_HOUR)
  } catch (error) {
    logFailure("count failed, limits skipped", error)
    return null
  }
}

/** Cron share of the time (RL-17): the unsent messages and the retention of paths. Placed after the account deletions and before the sweep. */
export const INCIDENT_SWEEP_BUDGET_MS = 8_000
export const INCIDENT_SWEEP_LIMIT = 5
/** The cron looks at this many of the oldest unsent incidents and chooses at most INCIDENT_SWEEP_LIMIT of them fairly between repositories (`pickFairly`). */
export const INCIDENT_SWEEP_WINDOW = 50
/** The webhook has had its try: only incidents older than this are taken by the cron (no double message for one in flight). */
export const INCIDENT_MIN_AGE_SECONDS = 120
/** The path of an incident is blanked after this many days (as the payloads of github_events, RL-41). */
export const INCIDENT_RETENTION_DAYS = 30
const REDACT_BATCH = 500

export type IncidentSweepCounts = { checked: number; sent: number; failed: number; redacted: number }

/** Never throws. Needs no GitHub, so it also runs during the pause after the rate limit. */
export async function sweepIncidents(deps: IncidentDeps): Promise<IncidentSweepCounts> {
  const now = deps.now ?? Date.now
  const startedAt = now()
  const counts: IncidentSweepCounts = { checked: 0, sent: 0, failed: 0, redacted: 0 }
  if (deps.notifier.configured()) {
    try {
      const ids = pickFairly(await deps.store.listUnsent(INCIDENT_SWEEP_WINDOW, INCIDENT_MIN_AGE_SECONDS), INCIDENT_SWEEP_LIMIT)
      for (const id of ids) {
        // Hard budget: a message that is started may take up to TELEGRAM_TIMEOUT_MS, so it is not started if that could pass the budget.
        if (now() - startedAt + TELEGRAM_TIMEOUT_MS > INCIDENT_SWEEP_BUDGET_MS) break
        counts.checked += 1
        if (await notifyIncident(deps, id)) counts.sent += 1
        else counts.failed += 1
      }
    } catch (error) {
      logFailure("sweep failed", error)
    }
  } else {
    console.info("[incidents] telegram not configured, unsent incidents wait")
  }
  try {
    counts.redacted = await deps.store.redactExpired(INCIDENT_RETENTION_DAYS, REDACT_BATCH)
  } catch (error) {
    logFailure("redact failed", error)
  }
  console.info(`[incidents] cron checked=${counts.checked} sent=${counts.sent} failed=${counts.failed} redacted=${counts.redacted}`)
  return counts
}
