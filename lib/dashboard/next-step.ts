import type { GradeBlockReason } from "@/lib/tickets/types"
import type { TestsState } from "./ticket-view"

/** What Home needs to know about the sprint run of an accepted invite. */
export type SprintProgress = {
  sprintPosition: number
  /** The run is completed (all tickets merged). */
  sprintDone: boolean
  /** Ticket being worked on: the first one that is not done. Null when there is none. */
  ticket: {
    code: string
    tests: TestsState | null
    passed: number
    total: number
    /** The current report is a block (tests or CI changed, a secret, files outside the ticket). */
    blocked?: boolean
    /** Why (RL-30); without it a block is read as tests_or_ci_modified. */
    blockReason?: GradeBlockReason | null
    /** The bot approved the current head (a stored GitHub review id, PR open and not merged): Home state 8. */
    approved?: boolean
    /** The number of the open PR (the "Merge on GitHub" link). */
    pr?: number | null
    /** The review row of the current head was closed with close_reason = 'gave_up'. */
    reviewGaveUp?: boolean
    /** The standup of this ticket exists and the user has not opened the Standup screen (RL-10). */
    standupUnread?: boolean
  } | null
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
  | { key: "standup" }
  | { key: "open-ticket"; code: string }
  | { key: "see-results"; code: string; failed: number; total: number }
  | { key: "tests-running"; code: string }
  | { key: "tests-passed"; code: string }
  | { key: "approved"; code: string; pr: number | null }
  | { key: "review-gave-up"; code: string }
  | { key: "tests-error"; code: string }
  | { key: "tests-blocked"; code: string; reason: GradeBlockReason }
  | { key: "retro"; sprint: number }
  | { key: "done" }
  /** Accepted invite but no ticket data (should not happen once ticket runs exist): the card shows only its title. */
  | { key: "none" }

/** The sprint after which the beta ends (ТЗ: two sprints). */
export const LAST_SPRINT_POSITION = 2

/** States 9 and 10, shared with the ticket finale (RL-55): the sprint is done -> retro; the last sprint -> both done. */
export function sprintEndStep(sprintPosition: number): Extract<NextStep, { key: "retro" | "done" }> {
  return sprintPosition >= LAST_SPRINT_POSITION ? { key: "done" } : { key: "retro", sprint: sprintPosition }
}

/**
 * The single "next step" of Home (ТЗ дашборд, states 1-10).
 *   5 (standup unread, ticket has no test results yet): "Your team is waiting at standup." / Join standup.   8: the bot approved the current head, the PR is not merged -> "Ana approved SLOT-NNN. You can merge." / Merge on GitHub.
 *   6: ticket without PR -> Continue / Open ticket.
 *   7: with a PR: running -> "Tests are running"; green -> state 8 "Ana approved SLOT-NNN. You can merge." when the bot approved, "Ana couldn't review this commit" when the review gave up, else "passed the tests";
 *      error -> "Tests didn't run" / See results; block -> its own text for the reason (RL-30) / See results;
 *      failed -> "Tests failed: N of M" / See results (N = failed criteria, M = criteria that ran).
 *   9: sprint done -> Open retro; 10: the last sprint done -> View your work.
 */
export function pickNextStep({ accessStatus, inviteStatus, progress }: NextStepInput): NextStep {
  if (inviteStatus === "pending") return { key: "accept-invite" }
  if (inviteStatus === "expired") return { key: "resend-invite" }
  if (inviteStatus === null) return { key: accessStatus === "active" ? "start" : "waiting" }
  if (!progress) return { key: "none" }
  if (progress.sprintDone) return sprintEndStep(progress.sprintPosition)
  const { ticket } = progress
  if (!ticket) return { key: "none" }
  // State 5: a new day (the ticket just opened), the standup is unread. Once the ticket has test results the user is past it.
  if (ticket.standupUnread && ticket.tests === null) return { key: "standup" }
  if (ticket.tests === "failed") {
    return { key: "see-results", code: ticket.code, failed: Math.max(ticket.total - ticket.passed, 0), total: ticket.total }
  }
  switch (ticket.tests) {
    case "running":
      return { key: "tests-running", code: ticket.code }
    case "passed":
      if (ticket.approved) return { key: "approved", code: ticket.code, pr: ticket.pr ?? null }
      return { key: ticket.reviewGaveUp ? "review-gave-up" : "tests-passed", code: ticket.code }
    case "error":
      return ticket.blocked ? { key: "tests-blocked", code: ticket.code, reason: ticket.blockReason ?? "tests_or_ci_modified" } : { key: "tests-error", code: ticket.code }
    default:
      return { key: "open-ticket", code: ticket.code }
  }
}
