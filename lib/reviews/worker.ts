import { GithubPausedError, GithubRateLimitError, logError } from "@/lib/tickets/errors"
import { decideAi } from "./ai-step"
import { giveUp } from "./give-up"
import { currentTarget, findOwnApprove, recordApprovedSafely } from "./target"
import { leaseEnd, nowOf } from "./clock"
import { CLAIM_BACKOFF_MINUTES, LEASE_SECONDS, MAX_CLAIMS, MAX_DIFF_DOWNLOAD_BYTES } from "./config"
import type { ReviewDeps, ReviewPatch, ReviewRow } from "./types"

/**
 * The approve is posted once per commit: a stored github_review_id is NOT trusted (GitHub may have dismissed that review after a push and a
 * force-push back); our own APPROVED review of exactly `row.head_sha` is looked up every time and adopted; else a new one is posted for
 * `row.head_sha` (commit_id is always sent, see ReviewGithub.approve), without a body when Ana has no text.
 * The lookups run BEFORE the AI result is written (they are reads); after that write, which is the last check of the lease, only the POST is left.
 */
async function processClaimed(row: ReviewRow, token: string, deps: ReviewDeps, written: (patch: ReviewPatch) => void): Promise<void> {
  // Every write needs the lease and a pending row; false = a new grade reset the row (or the lease was lost): stop, nothing more is sent.
  const write = (patch: ReviewPatch) => deps.store.update(row.id, token, patch)

  const ticket = await deps.store.loadTicket(row.ticket_run_id)
  const target = await currentTarget(deps, row, ticket)
  if (!target || !ticket) {
    // The PR is merged or closed, has another head, or the ticket is no longer in work: nothing to approve.
    await write({ status: "done", close_reason: "stale" })
    return
  }
  const diff = await deps.github.getDiff(target.repo, target.pr, MAX_DIFF_DOWNLOAD_BYTES)
  const decision = await decideAi(deps, row, ticket, diff)
  const existing = await findOwnApprove(deps, row, target)
  // This write also extends the lease: the AI call may have used most of it, and the POST must not run on an expired one.
  if (!(await write({ ...decision.patch, lease_until: leaseEnd(deps) }))) return
  // A failure after this point must see what is stored now (the outcome and the text of this claim), see onFailure.
  written(decision.patch)
  const reviewId = existing ?? (await deps.github.approve(target.repo, target.pr, row.head_sha, decision.comment))
  // A feed line for an approve that is not the stored one (new, or adopted from GitHub); the same commit of the ticket never makes a second line.
  if (reviewId !== row.github_review_id) await recordApprovedSafely(deps, ticket, row.head_sha)
  await write({ status: "done", github_review_id: reviewId })
}

/** The pause after a failed claim number `attempts` (1-based), from the next claim on. */
export const retryAfter = (attempts: number, now: Date): Date => {
  const minutes = CLAIM_BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), CLAIM_BACKOFF_MINUTES.length) - 1]
  return new Date(now.getTime() + minutes * 60_000)
}

/** `giveUp` never lets an error out, and is never repeated for the same claim. */
async function giveUpSafely(deps: ReviewDeps, row: ReviewRow, token: string): Promise<void> {
  try {
    await giveUp(deps, row, token)
  } catch (e) {
    logError("review give up failed", e, "reviews")
  }
}

/** A caught failure of a claim: the last claim gives up (with the row as it is stored now), any other pushes the lease by the backoff. Never throws. */
async function onFailure(row: ReviewRow, token: string, deps: ReviewDeps, error: unknown): Promise<void> {
  logError("review failed", error, "reviews")
  // RL-25: a rate limit caught here is saved as a pause (the later reviews wait for it); the row is retried by the usual backoff.
  if (error instanceof GithubRateLimitError) await deps.pause?.remember(error)
  // RL-25: a pause that is only obeyed (no request was sent) is not a failure of the review: the claim is given back (the attempt this claim
  // counted is refunded) and the lease is pushed to the end of the pause. No giveUp, even on the last claim.
  if (error instanceof GithubPausedError) {
    try {
      const wait = Math.max(1, error.retryAfterSeconds ?? 60)
      await deps.store.update(row.id, token, { attempts: Math.max(0, row.attempts - 1), lease_until: new Date(nowOf(deps).getTime() + wait * 1000).toISOString() })
    } catch (e) {
      logError("review pause handling failed", e, "reviews")
    }
    return
  }
  if (row.attempts >= MAX_CLAIMS) {
    await giveUpSafely(deps, row, token)
    return
  }
  try {
    await deps.store.setLeaseUntil(row.id, token, retryAfter(row.attempts, nowOf(deps)))
  } catch (e) {
    logError("review failure handling failed", e, "reviews")
  }
}

/**
 * Background review of one pending record. Never throws; logs only codes (no provider text, diff or comment).
 * Does nothing while the pipeline is off (REVIEW_PIPELINE_LIVE). A caught failure leaves the row pending with a pause (CLAIM_BACKOFF_MINUTES);
 * a worker that died without a catch is retried when its 180 s lease expires. After MAX_CLAIMS claims the review is given up (see giveUp).
 * `claim_review` and `listPendingIds` look at lease_until, so the pause needs no migration.
 * Documentation: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request , https://docs.github.com/en/rest/pulls/reviews
 */
export async function runReview(id: string, deps: ReviewDeps): Promise<void> {
  if (!deps.live) return
  // RL-25: during the pause after the GitHub rate limit the review is not claimed: it stays pending (no attempt is used up) and runs after the pause.
  if (await deps.pause?.isPaused()) return
  let claimed: ReviewRow | null
  try {
    claimed = await deps.store.claim(id, LEASE_SECONDS)
  } catch (error) {
    logError("review claim failed", error, "reviews")
    return
  }
  if (!claimed || claimed.lease_token === null) return
  const token = claimed.lease_token
  if (claimed.attempts > MAX_CLAIMS) {
    await giveUpSafely(deps, claimed, token)
    return
  }
  // What this claim has stored so far: the patch of the decision, once it is written.
  let current: ReviewRow = claimed
  try {
    await processClaimed(claimed, token, deps, (patch) => (current = { ...current, ...patch }))
  } catch (error) {
    await onFailure(current, token, deps, error)
  }
}
