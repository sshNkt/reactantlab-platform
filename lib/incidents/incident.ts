import { isGradeWorkflowPath } from "@/lib/tickets/grade"
import { codeText } from "@/lib/tickets/errors"
import { int, obj, str, type Obj } from "@/lib/tickets/payload"
import { buildIncidentMessage } from "./message"
import { pickFairly } from "./select"
import { TELEGRAM_TIMEOUT_MS } from "./telegram"
import { NotifyError, type IncidentDeps, type IncidentKind, type RecentCounts } from "./types"

/** workflow_run actions that record an incident: `requested` is the first sign of a run, `completed` is the safety net (the unique key stops a repeat). */
const RECORD_ACTIONS = ["requested", "completed"]
/** Runs made by GitHub itself (Dependabot, Pages, CodeQL) have a path that starts like this. */
const GITHUB_RUN_PREFIX = "dynamic/"

/** null = not an incident (the grade workflow, or no usable path). https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (`path`) */
export function classifyRun(run: Obj): IncidentKind | null {
  const path = str(run.path)
  if (path === null || isGradeWorkflowPath(path)) return null
  return path.startsWith(GITHUB_RUN_PREFIX) ? "github_run" : "foreign_workflow"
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

const logNotify = (where: string, error: unknown): void => {
  // A NotifyError carries a fixed reason; anything else is reduced to a code by codeText. Never the text of an error (the URL holds the bot token).
  const detail = error instanceof NotifyError ? `reason=${error.reason}` : codeText(error)
  console.error(`[incidents] ${where} ${detail}`)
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
    await deps.notifier.send(buildIncidentMessage(context))
    await deps.store.markNotified(id)
    return true
  } catch (error) {
    logNotify("notify failed", error)
    return false
  }
}

/**
 * RL-17 (PR 1): the webhook step for `workflow_run`. A run of a workflow other than grade.yml in a repository of any sprint run
 * (finished ones and a student between sprints included) is recorded once; the owner is told. Access is NOT touched here.
 * It runs before the pause after the GitHub rate limit and never asks GitHub (the database and Telegram only), so it works during the pause.
 * It never throws: a failure is logged with a code (no payload, no login, no repository name) and the normal handling of the event goes on.
 */
export async function handleWorkflowIncident(deps: IncidentDeps, action: string | null, payload: Obj): Promise<void> {
  if (action === null || !RECORD_ACTIONS.includes(action)) return
  const repoId = int(obj(payload.repository).id)
  const run = obj(payload.workflow_run)
  const kind = classifyRun(run)
  const runId = int(run.id)
  const path = str(run.path)
  if (repoId === null || kind === null || runId === null || path === null) return
  let incidentId: string | null = null
  try {
    const owner = await deps.store.findOwner(repoId)
    // An unknown repository (or a user whose deletion was confirmed) is ignored, as every other event of it.
    if (owner === null) return
    const fromOwnRepo = int(obj(run.head_repository).id) === repoId
    const byStudent = fromOwnRepo && int(obj(run.actor).id) === owner.github_id
    // The count and the write are not one transaction (no SQL change in this PR): two runs at the same moment may both pass, so the
    // limits can be exceeded by a few, never the other way round: the count is read BEFORE the row is written and only the new row is
    // suppressed, so the first messages of the hour are never lost. A failed count lets the incident through (record and tell, as before).
    const recent = await countRecent(deps, repoId, byStudent)
    if (recent !== null && recent.rows >= INCIDENT_ROWS_PER_HOUR) {
      console.warn(`[incidents] row limit reached, run not recorded: rows=${recent.rows} limit=${INCIDENT_ROWS_PER_HOUR}`)
      return
    }
    const recorded = await deps.store.record({ user_id: owner.user_id, repo_id: repoId, run_id: runId, path, event: str(run.event), kind, by_student: byStudent })
    let suppressed = recorded.suppressed
    if (recorded.created && !suppressed && recorded.id !== null && kind !== "github_run" && recent !== null && recent.messages >= INCIDENT_MESSAGES_PER_HOUR) {
      await deps.store.suppress(recorded.id)
      suppressed = true
    }
    if (recorded.created && !suppressed) incidentId = recorded.id
    console.info(`[incidents] workflow_run ${action}: kind=${kind} created=${recorded.created} suppressed=${suppressed}`)
  } catch (error) {
    logNotify("record failed", error)
    return
  }
  if (incidentId !== null) await notifyIncident(deps, incidentId)
}

/** Null when the count failed (logged with a code): the caller goes on without limits. */
async function countRecent(deps: IncidentDeps, repoId: number, byStudent: boolean): Promise<RecentCounts | null> {
  try {
    const since = (deps.now ?? Date.now)() - INCIDENT_LIMIT_WINDOW_MS
    return await deps.store.countRecent(repoId, byStudent, since, INCIDENT_ROWS_PER_HOUR)
  } catch (error) {
    logNotify("count failed, limits skipped", error)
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
      logNotify("sweep failed", error)
    }
  } else {
    console.info("[incidents] telegram not configured, unsent incidents wait")
  }
  try {
    counts.redacted = await deps.store.redactExpired(INCIDENT_RETENTION_DAYS, REDACT_BATCH)
  } catch (error) {
    logNotify("redact failed", error)
  }
  console.info(`[incidents] cron checked=${counts.checked} sent=${counts.sent} failed=${counts.failed} redacted=${counts.redacted}`)
  return counts
}
