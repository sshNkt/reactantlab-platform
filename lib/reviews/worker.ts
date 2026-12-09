import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { GithubRateLimitError, logError, SECONDARY_LIMIT_MIN_WAIT_SECONDS } from "@/lib/tickets/errors"
import { decideAi } from "./ai-step"
import { giveUp, giveUpPatch } from "./give-up"
import { currentTarget, findOwnApprove, recordApprovedSafely } from "./target"
import { leaseEnd, nowOf } from "./clock"
import { CLAIM_BACKOFF_MINUTES, LEASE_SECONDS, MAX_CLAIMS, MAX_CLAIMS_HARD, MAX_DIFF_DOWNLOAD_BYTES, RATE_LIMIT_MAX_PAUSE_SECONDS, RATE_LIMIT_REFUND_WINDOW_MS } from "./config"
import type { ReviewDeps, ReviewPatch, ReviewRow } from "./types"

/**
 * The approve is posted once per commit: a stored github_review_id is NOT trusted (GitHub may have dismissed that review after a push and a
 * force-push back); our own APPROVED review of exactly `row.head_sha` is looked up every time and adopted; else a new one is posted for
 * `row.head_sha` (commit_id is always sent, see ReviewGithub.approve), without a body when Ana has no text.
 * RL-25: the AI result is written right after the paid call, BEFORE any further GitHub request (a pause or a failure there must not lose the paid
 * answer: the next claim finds it stored for this diff and does not call the AI again). The write extends the lease; after the lookup of our own
 * approve the lease is checked and extended once more, and only the POST is left.
 */
async function processClaimed(row: ReviewRow, token: string, deps: ReviewDeps, written: (patch: ReviewPatch, aiFailed: boolean) => void): Promise<void> {
  // Every write needs the lease and a pending row; false = a new grade reset the row (or the lease was lost): stop, nothing more is sent.
  const write = (patch: ReviewPatch) => deps.store.update(row.id, token, patch)

  const ticket = await deps.store.loadTicket(row.user_id, row.ticket_run_id)
  if (ticket?.accessRevoked) {
    // RL-17: the repository is archived and the student has no access: no diff, no AI call, no approve. The row is closed like a review that is out of date.
    await write({ status: "done", close_reason: "stale" })
    return
  }
  const target = await currentTarget(deps, row, ticket)
  if (!target || !ticket) {
    // The PR is merged or closed, has another head, or the ticket is no longer in work: nothing to approve.
    await write({ status: "done", close_reason: "stale" })
    return
  }
  const diff = await deps.github.getDiff(target.repo, target.pr, MAX_DIFF_DOWNLOAD_BYTES)
  const decision = await decideAi(deps, row, ticket, diff)
  // This write also extends the lease: the AI call may have used most of it.
  if (!(await write({ ...decision.patch, lease_until: leaseEnd(deps) }))) return
  // A failure after this point must see what is stored now (the outcome and the text of this claim), see onFailure.
  written(decision.patch, decision.aiFailed === true)
  const existing = await findOwnApprove(deps, row, target)
  // The last check of the lease (it is extended too): the lookup may have been slow, and only the POST follows.
  if (!(await deps.store.setLeaseUntil(row.id, token, new Date(leaseEnd(deps))))) return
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

/**
 * RL-25: the GitHub rate limit (a real one or only the obeyed pause) is not a failure of the review, on any claim, the last one included: the
 * limit is saved as a pause (a real one; an obeyed pause is not extended), the attempt this claim counted is given back and the lease is pushed
 * to the end of the pause (at most RATE_LIMIT_MAX_PAUSE_SECONDS; a limit without a stated wait, or with a shorter one, counts the documented
 * minimum of 60 s). No giveUp. This holds only for RATE_LIMIT_REFUND_WINDOW_MS from the creation of the row (`created_at`), and not for a claim
 * in which the AI was called and failed (`aiFailed`, RL-38): that attempt stays used (an ordinary failure), so repeated AI calls stay bounded.
 * Past the window the limit is an ordinary failure without exceptions (the attempt stays used, MAX_CLAIMS and giveUp apply). A limit inside
 * giveUp past the window waits out the pause, and from MAX_CLAIMS_HARD claims on closes the row `gave_up` without a GitHub request for the close itself, only its write (the claim before that has already made requests, where the limit
 * was caught; accepted limit: an approve may have gone out before the write failed; a new grade finds it, see findOwnApprove).
 * A log line with the id of the review is written when an attempt is given back. Never throws.
 */
async function onRateLimit(row: ReviewRow, token: string, deps: ReviewDeps, error: GithubRateLimitError, fromGiveUp = false, aiFailed = false): Promise<void> {
  try {
    await deps.pause?.remember(error)
    const now = nowOf(deps)
    const wait = Math.min(RATE_LIMIT_MAX_PAUSE_SECONDS, Math.max(SECONDARY_LIMIT_MIN_WAIT_SECONDS, error.retryAfterSeconds ?? SECONDARY_LIMIT_MIN_WAIT_SECONDS))
    const pauseEnd = new Date(now.getTime() + wait * 1000)
    const waitedMs = now.getTime() - Date.parse(row.created_at)
    // An unreadable creation time counts as "waited too long": the safe side (the old rules), never an endless refund.
    const inWindow = waitedMs <= RATE_LIMIT_REFUND_WINDOW_MS
    if (inWindow && !aiFailed) {
      if (await deps.store.update(row.id, token, { attempts: Math.max(0, row.attempts - 1), lease_until: pauseEnd.toISOString() })) {
        console.warn(`[reviews] rate_limited_refund review=${row.id} wait_s=${wait}`)
      }
      return
    }
    if (fromGiveUp) {
      // Inside giveUp the window is over (in it a limit is refunded above): wait out the pause, or, past MAX_CLAIMS_HARD claims, close without GitHub.
      if (row.attempts >= MAX_CLAIMS_HARD) await closeBlind(row, token, deps)
      else await deps.store.setLeaseUntil(row.id, token, pauseEnd)
      return
    }
    // RL-38 Q4 (a failed AI call, the limit in the window): the lease is not before the end of the pause, else the next claim would hit the limit again.
    await ordinaryFailure(row, token, deps, inWindow ? pauseEnd : undefined)
  } catch (e) {
    if (!(await logUnlessUserGone(e, row.user_id, "review"))) logError("review pause handling failed", e, "reviews")
  }
}

/** RL-38: gave_up without any GitHub request (the limit would hit it again). Logged only after the guarded write succeeded. */
async function closeBlind(row: ReviewRow, token: string, deps: ReviewDeps): Promise<void> {
  if (await deps.store.update(row.id, token, giveUpPatch(row))) console.error(`[reviews] gave_up review=${row.id} blind=1`)
}

/** `giveUp` never lets an error out (except it hands a rate limit to onRateLimit), and is never repeated for the same claim. */
async function giveUpSafely(deps: ReviewDeps, row: ReviewRow, token: string): Promise<void> {
  try {
    await giveUp(deps, row, token)
  } catch (e) {
    if (e instanceof GithubRateLimitError) {
      logError("review give up rate limited", e, "reviews")
      await onRateLimit(row, token, deps, e, true)
      return
    }
    if (!(await logUnlessUserGone(e, row.user_id, "review"))) logError("review give up failed", e, "reviews")
  }
}

/**
 * A failure that is not the rate limit (or the limit past its window): the last claim gives up (with the row as it is stored now), any other pushes the lease
 * by the backoff, or to `notBefore` (the end of a limit pause) when that is later. Never throws.
 */
async function ordinaryFailure(row: ReviewRow, token: string, deps: ReviewDeps, notBefore?: Date): Promise<void> {
  if (row.attempts >= MAX_CLAIMS) {
    await giveUpSafely(deps, row, token)
    return
  }
  try {
    const backoffEnd = retryAfter(row.attempts, nowOf(deps))
    await deps.store.setLeaseUntil(row.id, token, notBefore && notBefore > backoffEnd ? notBefore : backoffEnd)
  } catch (e) {
    if (!(await logUnlessUserGone(e, row.user_id, "review"))) logError("review failure handling failed", e, "reviews")
  }
}

/** A caught failure of a claim. Never throws. */
async function onFailure(row: ReviewRow, token: string, deps: ReviewDeps, error: unknown, aiFailed = false): Promise<void> {
  // RL-16: the user was deleted meanwhile: nothing to retry, nothing to log as an error.
  if (await logUnlessUserGone(error, row.user_id, "review")) return
  logError("review failed", error, "reviews")
  if (error instanceof GithubRateLimitError) {
    await onRateLimit(row, token, deps, error, false, aiFailed)
    return
  }
  await ordinaryFailure(row, token, deps)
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
  let aiFailed = false
  try {
    await processClaimed(claimed, token, deps, (patch, failed) => {
      current = { ...current, ...patch }
      aiFailed = failed
    })
  } catch (error) {
    await onFailure(current, token, deps, error, aiFailed)
  }
}
