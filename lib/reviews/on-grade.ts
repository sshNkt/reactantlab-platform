import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { logError } from "@/lib/tickets/errors"
import { WORKING_STATUSES, type TestsResult, type TicketRun } from "@/lib/tickets/types"
import type { BlockReason, ReviewRow, ReviewStatus, ReviewStore, ReviewVerdict } from "./types"

export type ReviewPlan = { verdict: ReviewVerdict; blockReason: BlockReason | null; status: ReviewStatus }

/**
 * What a counted grade run means for the review (RL-09):
 * - blocked (a secret in the diff, tests or CI changed, files outside the ticket; RL-30): done, changes_requested, the reason of the block (no AI review);
 * - tests failed: done, changes_requested, tests_failed;
 * - the run itself failed (error): done, changes_requested, no block reason;
 * - green: pending (the worker reviews the diff and approves); but a code_review ticket (the PR is Kai's) is done at once:
 *   verdict approve, no AI review, and the bot never approves it.
 */
export function planReview(ticketType: string, result: Pick<TestsResult, "status" | "block_reason">): ReviewPlan {
  if (result.block_reason) return { verdict: "changes_requested", blockReason: result.block_reason, status: "done" }
  if (result.status === "failed") return { verdict: "changes_requested", blockReason: "tests_failed", status: "done" }
  if (result.status === "error") return { verdict: "changes_requested", blockReason: null, status: "done" }
  return { verdict: "approve", blockReason: null, status: ticketType === "code_review" ? "done" : "pending" }
}

export type GradeCounted = { ticket: Pick<TicketRun, "id" | "type">; userId: string; result: TestsResult }

/** The ticket hook of the grade loop (`TicketDeps.reviews`). Both methods never throw. */
export type ReviewHooks = {
  /** After a grade run was counted: writes the review record; a pending one is handed to `schedule`. */
  onGradeCounted(input: GradeCounted): Promise<void>
  /** Reconcile: records the review of a ticket in work whose result for the current head has none yet. Idempotent. */
  ensureForTicket(ticket: TicketRun): Promise<void>
}

export type ReviewHookOptions = {
  store: ReviewStore
  /** Called with the id of a pending review; absent where nothing starts the worker (the cron drain picks it up). */
  schedule?: (id: string) => void
}

/** `review_upsert_for_grade` for one result; a redelivery or an older run changes nothing. Returns the current row. */
export function upsertReview(store: ReviewStore, input: GradeCounted): Promise<ReviewRow> {
  const { result, ticket, userId } = input
  const plan = planReview(ticket.type, result)
  return store.upsertForGrade({
    userId,
    ticketRunId: ticket.id,
    headSha: result.head_sha,
    gradeRunId: result.run.id,
    gradeRunAttempt: result.run.attempt,
    verdict: plan.verdict,
    blockReason: plan.blockReason,
    status: plan.status,
  })
}

/** The result of the ticket is the current one: its commit and PR are the ones the ticket has now. */
const isCurrentResult = (t: TicketRun): t is TicketRun & { tests_result: TestsResult } =>
  WORKING_STATUSES.includes(t.status) &&
  t.tests_result !== null &&
  t.head_sha !== null &&
  t.tests_result.head_sha === t.head_sha &&
  (t.tests_result.pr_number ?? null) === t.pr_number &&
  t.pr_number !== null

/** The stored grade pair is strictly older than the run of the result. */
const isOlderGrade = (have: { grade_run_id: number | null; grade_run_attempt: number | null }, run: { id: number; attempt: number }): boolean =>
  (have.grade_run_id ?? -1) < run.id || ((have.grade_run_id ?? -1) === run.id && (have.grade_run_attempt ?? -1) < run.attempt)

export function createReviewHooks({ store, schedule }: ReviewHookOptions): ReviewHooks {
  const record = async (input: GradeCounted, what: string) => {
    try {
      const row = await upsertReview(store, input)
      if (row.status === "pending") schedule?.(row.id)
    } catch (error) {
      if (await logUnlessUserGone(error, input.userId, "review")) return
      logError(what, error, "reviews")
    }
  }
  return {
    onGradeCounted: (input) => record(input, "review record failed"),
    async ensureForTicket(ticket) {
      if (!isCurrentResult(ticket)) return
      // Stuck pending rows with the same grade pair are not touched here: only the cron drain picks them up (DRAIN_LIMIT per pass); the sweep does not reschedule them.
      // A cheap select first: the RPC runs only when there is no record for this head or its grade pair is older than the result.
      try {
        const have = await store.findForHead(ticket.user_id, ticket.id, ticket.tests_result.head_sha)
        if (have && !isOlderGrade(have, ticket.tests_result.run)) return
      } catch (error) {
        if (!(await logUnlessUserGone(error, ticket.user_id, "review"))) logError("review lookup failed", error, "reviews")
      }
      await record({ ticket, userId: ticket.user_id, result: ticket.tests_result }, "review backfill failed")
    },
  }
}
