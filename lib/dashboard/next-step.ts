import type { TestsState } from "./ticket-view"

/** What Home needs to know about the sprint run of an accepted invite. */
export type SprintProgress = {
  sprintPosition: number
  /** The run is completed (all tickets merged). */
  sprintDone: boolean
  /** Ticket being worked on: the first one that is not done. Null when there is none. */
  ticket: { code: string; tests: TestsState | null; passed: number; total: number } | null
}

export type NextStepInput = {
  accessStatus: string
  /** Invite status of the finished run; null when the project is not started (no run, or setup unfinished). */
  inviteStatus: "pending" | "accepted" | "expired" | null
  progress?: SprintProgress | null
}

export type NextStep =
  | { key: "waiting" }
  | { key: "start" }
  | { key: "accept-invite" }
  | { key: "resend-invite" }
  | { key: "open-ticket"; code: string }
  | { key: "see-results"; code: string; failed: number; total: number }
  | { key: "retro"; sprint: number }
  | { key: "done" }
  /** Accepted invite but no ticket data (should not happen once ticket runs exist): the card shows only its title. */
  | { key: "none" }

/** The sprint after which the beta ends (ТЗ: two sprints). */
export const LAST_SPRINT_POSITION = 2

/**
 * The single "next step" of Home (ТЗ дашборд, states 1-10).
 *   5 (standup unread): not shown, the standup is a stub.   8 (approved, not merged): does not occur, there is no approve yet.
 *   6: ticket without PR, or any state with a PR except red tests (running, green and waiting, error) -> Continue / Open ticket.
 *   7: current report failed -> "Tests failed: N of M" / See results (N = failed criteria, M = criteria that ran).
 *   9: sprint done -> Open retro; 10: the last sprint done -> View your work.
 */
export function pickNextStep({ accessStatus, inviteStatus, progress }: NextStepInput): NextStep {
  if (inviteStatus === "pending") return { key: "accept-invite" }
  if (inviteStatus === "expired") return { key: "resend-invite" }
  if (inviteStatus === null) return { key: accessStatus === "active" ? "start" : "waiting" }
  if (!progress) return { key: "none" }
  if (progress.sprintDone) {
    return progress.sprintPosition >= LAST_SPRINT_POSITION ? { key: "done" } : { key: "retro", sprint: progress.sprintPosition }
  }
  const { ticket } = progress
  if (!ticket) return { key: "none" }
  if (ticket.tests === "failed") {
    return { key: "see-results", code: ticket.code, failed: Math.max(ticket.total - ticket.passed, 0), total: ticket.total }
  }
  return { key: "open-ticket", code: ticket.code }
}
