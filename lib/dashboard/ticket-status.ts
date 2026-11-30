import type { ReviewCardState } from "@/lib/reviews/screen"
import type { TicketRun } from "@/lib/tickets/types"
import { currentReport, stepsOf } from "./ticket-view"

/**
 * RL-31: what the ticket page needs to follow a run live. Pure, no I/O. The page (server render) and the status endpoint
 * (`/api/ticket-status`) both build their answer with `ticketStatusOf` from the same inputs, so an unchanged page gives an equal fingerprint.
 */

/** The fields of a ticket run that the page shows (a subset of `TicketRun`). */
export type TicketStatusRun = Pick<
  TicketRun,
  "status" | "pr_number" | "head_sha" | "tests_result" | "attempts" | "read_at" | "branch_pushed_at" | "pushed_at"
> & { merged_head_sha: string | null; merged_pr_number: number | null }

export type TicketStatus = {
  /** A result is still on its way: poll. */
  waiting: boolean
  /** Compact stamp of what the page shows; a different stamp means the page is out of date. */
  fingerprint: string
}

/**
 * Waiting = a PR is linked (so there is a head commit to grade) and the result for that commit is not final yet:
 *  - no current report for the head sha of the PR (not run yet, running, or only a report of an older commit), or
 *  - the report is green and Ana's review of that commit is pending ("Ana is reviewing..."), or has no record yet:
 *    the record is written by a separate call after the run is counted (lib/tickets/grade.ts, `onGradeCounted`), not in the same
 *    transaction, so for a moment a green current report has no review row; the reconcile of the webhook / cron backfills a lost one.
 * Locked and done tickets, a red or blocked report, a finished or given-up review and a ticket without a PR never wait:
 * without a PR no grade run is counted, so a bare push has no result to wait for (the page notices the PR on the next check).
 */
/** `reviewRecorded`: a review row exists for the head commit (false only when the row is missing). */
export function isWaiting(run: TicketStatusRun, review: ReviewCardState, reviewRecorded = true): boolean {
  if (run.status === "locked" || run.status === "done") return false
  if (run.pr_number === null || run.head_sha === null) return false
  const report = currentReport(run)
  if (!report) return true
  const green = report.status === "passed" && !report.block_reason
  return green && (review.kind === "pending" || !reviewRecorded)
}

const reviewKey = (review: ReviewCardState): string => {
  switch (review.kind) {
    case "approved":
      return `approved@${review.at}:${review.note ?? ""}`
    case "blocked":
      return `blocked@${review.at}`
    default:
      return review.kind
  }
}

/**
 * Stamp of the visible state: status, PR and head sha, the current report (run, attempt, status, totals), the review card, the steps,
 * the attempt counter and the merged-without-tests marker. The stamp does not depend on `read_at` (the open page counts as Read).
 */
export function fingerprintOf(run: TicketStatusRun, review: ReviewCardState): string {
  const report = currentReport(run)
  const steps = stepsOf(run, true)
    .map((s) => s.state[0])
    .join("")
  const reportKey = report
    ? [report.run.id, report.run.attempt, report.status, report.block_reason ?? "", report.passed, report.total].join(".")
    : "-"
  return [run.status, run.pr_number ?? "-", run.head_sha ?? "-", reportKey, reviewKey(review), steps, run.attempts, run.merged_pr_number ?? "-"].join("|")
}

export function ticketStatusOf(run: TicketStatusRun, review: ReviewCardState, reviewRecorded = true): TicketStatus {
  return { waiting: isWaiting(run, review, reviewRecorded), fingerprint: fingerprintOf(run, review) }
}

/** The answer of `/api/ticket-status`, read by the client: anything else is ignored. */
export function parseTicketStatus(value: unknown): TicketStatus | null {
  if (typeof value !== "object" || value === null) return null
  const { waiting, fingerprint } = value as Record<string, unknown>
  if (typeof waiting !== "boolean" || typeof fingerprint !== "string" || fingerprint === "" || fingerprint.length > 300) return null
  return { waiting, fingerprint }
}
