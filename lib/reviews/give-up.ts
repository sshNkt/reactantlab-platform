import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { GithubRateLimitError, logError } from "@/lib/tickets/errors"
import { leaseEnd } from "./clock"
import { currentTarget, findOwnApprove, recordApprovedSafely } from "./target"
import type { ReviewDeps, ReviewPatch, ReviewRow } from "./types"

const isFinished = (o: ReviewRow["ai_outcome"]): boolean => o === "ok" || o === "reused"

/**
 * One last try of the approve without a text, before the review is given up. Never throws.
 * - "done": the row is closed normally (approved, or the target is no longer current: nothing to approve, as in any stale case),
 *   or the lease was lost (a new grade reset the row): nothing more is done;
 * - "failed": the lookups or the POST failed.
 * Same rules as the normal path: only for a current target, own approve adopted first, commit_id = row.head_sha, body null.
 * The ai_outcome stays as it is (null becomes "error").
 */
async function lastApprove(deps: ReviewDeps, row: ReviewRow, token: string): Promise<"done" | "failed"> {
  try {
    const ticket = await deps.store.loadTicket(row.user_id, row.ticket_run_id)
    const target = await currentTarget(deps, row, ticket)
    if (!target || !ticket) {
      // false = a new grade reset the row: nothing is left to close, the same result either way.
      await deps.store.update(row.id, token, { status: "done", close_reason: "stale" })
      return "done"
    }
    // The stored id is not trusted (the review may be dismissed): our own APPROVED review of this commit is looked up.
    const existing = await findOwnApprove(deps, row, target)
    // The last check of the lease (it is extended too): only the POST follows.
    if (!(await deps.store.setLeaseUntil(row.id, token, new Date(leaseEnd(deps))))) return "done"
    const reviewId = existing ?? (await deps.github.approve(target.repo, target.pr, row.head_sha, null))
    if (reviewId !== row.github_review_id) await recordApprovedSafely(deps, ticket, row.head_sha)
    await deps.store.update(row.id, token, { status: "done", github_review_id: reviewId, ...(row.ai_outcome === null ? { ai_outcome: "error" as const } : {}) })
    return "done"
  } catch (e) {
    // RL-25: the rate limit is not a failure of the approve: it goes up, the row is not given up.
    if (e instanceof GithubRateLimitError) throw e
    if (await logUnlessUserGone(e, row.user_id, "review")) return "failed"
    logError("review last approve failed", e, "reviews")
    return "failed"
  }
}

/**
 * After a failed last approve: the approve may have gone out while the write of "done" failed. Our own approve of the current target is looked up;
 * found = the row is closed as done with its id (no gave_up). Any failure of the check (or of this write) = false: the row is given up as before.
 */
async function approvedAlready(deps: ReviewDeps, row: ReviewRow, token: string): Promise<boolean> {
  try {
    const ticket = await deps.store.loadTicket(row.user_id, row.ticket_run_id)
    const target = await currentTarget(deps, row, ticket)
    if (!target || !ticket) return false
    const reviewId = await findOwnApprove(deps, row, target)
    if (reviewId === null) return false
    if (reviewId !== row.github_review_id) await recordApprovedSafely(deps, ticket, row.head_sha)
    await deps.store.update(row.id, token, { status: "done", github_review_id: reviewId, ...(row.ai_outcome === null ? { ai_outcome: "error" as const } : {}) })
    return true
  } catch (e) {
    if (e instanceof GithubRateLimitError) throw e
    if (await logUnlessUserGone(e, row.user_id, "review")) return false
    logError("review approve check failed", e, "reviews")
    return false
  }
}

/**
 * The patch that closes a review as given up. A text of Ana for the current diff (ok or reused) is kept; otherwise outcome "error" and no text.
 * RL-38: the id of a paid call stays only if the outcome already was "error" (a paid answer that is not to be paid for again); a stub or an empty
 * outcome loses its id, so after a new grade step 5 of decideAi (lib/reviews/ai-step.ts) does not wrongly skip the AI.
 */
export function giveUpPatch(row: ReviewRow): ReviewPatch {
  return isFinished(row.ai_outcome)
    ? { status: "done", close_reason: "gave_up" }
    : { status: "done", ai_outcome: "error", comment: null, rubric_scores: {}, close_reason: "gave_up", ai_call_id: row.ai_outcome === "error" ? row.ai_call_id : null }
}

/**
 * The review cannot be finished: after one last approve without a text (see lastApprove) and a check that no approve of ours is on the PR already (approvedAlready), the row is closed without an approve.
 * A text of Ana for the current diff (ok or reused) is kept; otherwise outcome "error" and no text.
 * The loud line is written only after the guarded write succeeded (a row that a new grade reset is not touched and not logged).
 * Only the id is logged. A GitHub rate limit (real or obeyed pause) is thrown to the caller (the worker pauses the row), never counted as a failure: no gave_up.
 */
export async function giveUp(deps: ReviewDeps, row: ReviewRow, token: string): Promise<void> {
  if ((await lastApprove(deps, row, token)) === "done") return
  if (await approvedAlready(deps, row, token)) return
  if (await deps.store.update(row.id, token, giveUpPatch(row))) console.error(`[reviews] gave_up review=${row.id}`)
}
