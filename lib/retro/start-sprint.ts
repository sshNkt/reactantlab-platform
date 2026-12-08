import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { logError } from "@/lib/tickets/errors"

/** Start of the next sprint in the same repository (RL-13a). */

export type StartNextOutcome =
  | { ok: true; created: boolean; sprintRunId: string }
  | { ok: false; reason: "no_run" | "not_completed" | "last_sprint" | "no_feedback" }

export type StartSprintDeps = {
  /** RL-17: access to a repository of this user was taken away (`sprint_runs.access_revoked_at`): the next sprint is not started (`start_next_sprint` does not know the mark). */
  hasRevokedAccess(userId: string): Promise<boolean>
  /**
   * Writes Work on next of the last finished sprint into the team memory (`ensureWorkOnNext`), so that the standup of the new sprint can read it.
   * Optional; idempotent. It runs BEFORE the new sprint run and its standups are created. A failure is logged and the start goes on.
   */
  saveWorkOnNext?(userId: string): Promise<void>
  /** `public.start_next_sprint`: creates (or finds) the sprint run of the next sprint. */
  startNext(userId: string): Promise<StartNextOutcome>
  /** Ticket runs of the new sprint run (SLOT-201 open, the rest locked, feed line "Sprint 2 started"); idempotent. */
  ensureTicketRuns(sprintRunId: string): Promise<void>
}

export type StartSprintResult = { ok: true; sprintRunId: string } | { ok: false }

/** Idempotent: a second click finds the run created by the first and repeats only the idempotent `ensureTicketRuns`. */
export async function startNextSprint(deps: StartSprintDeps, userId: string): Promise<StartSprintResult> {
  // Before anything is written (the note of the team memory included). Not atomic with `start_next_sprint`: a start that passed this check in the
  // same instant as the revoke creates a run without the mark; the window is accepted: that run is reconciled against an archived repository (errors are logged, nothing is written to GitHub) until the next `markRevoked` of the repository or the owner's SQL (docs/ops/org-protection.md) marks it.
  if (await deps.hasRevokedAccess(userId)) return { ok: false }
  // A note that was not written must not keep the student from the next sprint: the retro screen has already tried to write it, the standup just has no addendum.
  try {
    await deps.saveWorkOnNext?.(userId)
  } catch (error) {
    if (!(await logUnlessUserGone(error, userId, "retro"))) logError("work on next before sprint start failed", error, "retro")
  }
  const outcome = await deps.startNext(userId)
  if (!outcome.ok) return { ok: false }
  await deps.ensureTicketRuns(outcome.sprintRunId)
  return { ok: true, sprintRunId: outcome.sprintRunId }
}

const REASONS = ["no_run", "not_completed", "last_sprint", "no_feedback"] as const

/** Checks the jsonb answer of `start_next_sprint`; anything unexpected is an error (never a silent success). */
export function parseStartNextOutcome(data: unknown): StartNextOutcome {
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("start_next_sprint: unexpected result")
  const out = data as Record<string, unknown>
  if (out.ok === true) {
    if (typeof out.created !== "boolean" || typeof out.sprint_run_id !== "string" || out.sprint_run_id === "") {
      throw new Error("start_next_sprint: unexpected result")
    }
    return { ok: true, created: out.created, sprintRunId: out.sprint_run_id }
  }
  const reason = REASONS.find((r) => r === out.reason)
  if (out.ok !== false || !reason) throw new Error("start_next_sprint: unexpected result")
  return { ok: false, reason }
}
