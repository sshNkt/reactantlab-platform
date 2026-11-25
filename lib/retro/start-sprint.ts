/** Start of the next sprint in the same repository (RL-13a). */

export type StartNextOutcome =
  | { ok: true; created: boolean; sprintRunId: string }
  | { ok: false; reason: "no_run" | "not_completed" | "last_sprint" | "no_feedback" }

export type StartSprintDeps = {
  /** The last finished run of the user has a retro answer (Send or Skip). Without it the next sprint does not start. */
  hasFeedback(userId: string): Promise<boolean>
  /** `public.start_next_sprint`: creates (or finds) the sprint run of the next sprint. */
  startNext(userId: string): Promise<StartNextOutcome>
  /** Ticket runs of the new sprint run (SLOT-201 open, the rest locked, feed line "Sprint 2 started"); idempotent. */
  ensureTicketRuns(sprintRunId: string): Promise<void>
}

export type StartSprintResult = { ok: true; sprintRunId: string } | { ok: false }

/** Idempotent: a second click finds the run created by the first and repeats only the idempotent `ensureTicketRuns`. */
export async function startNextSprint(deps: StartSprintDeps, userId: string): Promise<StartSprintResult> {
  if (!(await deps.hasFeedback(userId))) return { ok: false }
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
