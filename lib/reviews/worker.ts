import { WORKING_STATUSES } from "@/lib/tickets/types"
import { logError } from "@/lib/tickets/errors"
import { splitRepoName, type RepoRef } from "@/lib/tickets/github"
import { decideAi } from "./ai-step"
import { CLAIM_BACKOFF_MINUTES, LEASE_SECONDS, MAX_CLAIMS, MAX_DIFF_DOWNLOAD_BYTES } from "./config"
import type { ReviewDeps, ReviewPatch, ReviewRow, ReviewTicket } from "./types"

type Target = { repo: RepoRef; pr: number }

/** The review still describes the PR: the grade pair, the head and the ticket are the current ones, and the PR on GitHub is open at that head. Null = no action is due. */
async function currentTarget(deps: ReviewDeps, row: ReviewRow, ticket: ReviewTicket | null): Promise<Target | null> {
  const result = ticket?.testsResult
  if (!ticket || !result || row.verdict !== "approve") return null
  if (!WORKING_STATUSES.includes(ticket.status) || ticket.headSha !== row.head_sha || ticket.prNumber === null) return null
  if (result.head_sha !== row.head_sha || result.run.id !== row.grade_run_id || result.run.attempt !== row.grade_run_attempt) return null
  const repo = splitRepoName(ticket.repo)
  if (!repo) return null
  const pull = await deps.github.getPull(repo, ticket.prNumber)
  if (!pull || pull.state !== "open" || pull.headSha !== row.head_sha) return null
  return { repo, pr: ticket.prNumber }
}

/** The id of our own APPROVED review of exactly this commit that is already on the PR (the worker may have died after the POST), else null. */
async function findOwnApprove(deps: ReviewDeps, row: ReviewRow, target: Target): Promise<number | null> {
  const bot = await deps.bot()
  const reviews = await deps.github.listReviews(target.repo, target.pr)
  return reviews.find((r) => r.state === "APPROVED" && r.commitId === row.head_sha && r.authorId === bot.id)?.id ?? null
}

/**
 * The approve is posted once: a stored id wins (no request at all); else our own approve of this commit is adopted; else it is posted for
 * `row.head_sha` (commit_id is always sent, see ReviewGithub.approve), without a body when Ana has no text.
 * The lookups run BEFORE the AI result is written (they are reads); after that write, which is the last check of the lease, only the POST is left.
 */
async function processClaimed(row: ReviewRow, token: string, deps: ReviewDeps): Promise<void> {
  // Every write needs the lease and a pending row; false = a new grade reset the row (or the lease was lost): stop, nothing more is sent.
  const write = (patch: ReviewPatch) => deps.store.update(row.id, token, patch)

  const ticket = await deps.store.loadTicket(row.ticket_run_id)
  const target = await currentTarget(deps, row, ticket)
  if (!target || !ticket) {
    await write({ status: "done" })
    return
  }
  const diff = await deps.github.getDiff(target.repo, target.pr, MAX_DIFF_DOWNLOAD_BYTES)
  const decision = await decideAi(deps, row, ticket, diff)
  const existing = row.github_review_id ?? (await findOwnApprove(deps, row, target))
  if (!(await write(decision.patch))) return
  const reviewId = existing ?? (await deps.github.approve(target.repo, target.pr, row.head_sha, decision.comment))
  await write({ status: "done", github_review_id: reviewId })
}

const isFinished = (o: ReviewRow["ai_outcome"]): boolean => o === "ok" || o === "reused"

/** Gives up: done, no approve. A text of Ana for the current diff (ok or reused) is kept; otherwise outcome "error" and no text. */
async function giveUp(row: ReviewRow, token: string, deps: ReviewDeps): Promise<void> {
  console.error(`[reviews] gave_up review=${row.id}`)
  await deps.store.update(row.id, token, isFinished(row.ai_outcome) ? { status: "done" } : { status: "done", ai_outcome: "error", comment: null, rubric_scores: {} })
}

/** The pause after a failed claim number `attempts` (1-based), from the next claim on. */
export const retryAfter = (attempts: number, now: Date): Date => {
  const minutes = CLAIM_BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), CLAIM_BACKOFF_MINUTES.length) - 1]
  return new Date(now.getTime() + minutes * 60_000)
}

/** A caught failure of a claim: the last claim gives up, any other pushes the lease by the backoff. Never throws. */
async function onFailure(row: ReviewRow, token: string, deps: ReviewDeps, error: unknown): Promise<void> {
  logError("review failed", error, "reviews")
  try {
    if (row.attempts >= MAX_CLAIMS) await giveUp(row, token, deps)
    else await deps.store.setLeaseUntil(row.id, token, retryAfter(row.attempts, deps.now?.() ?? new Date()))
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
  let claimed: ReviewRow | null
  try {
    claimed = await deps.store.claim(id, LEASE_SECONDS)
  } catch (error) {
    logError("review claim failed", error, "reviews")
    return
  }
  if (!claimed || claimed.lease_token === null) return
  const token = claimed.lease_token
  try {
    if (claimed.attempts > MAX_CLAIMS) await giveUp(claimed, token, deps)
    else await processClaimed(claimed, token, deps)
  } catch (error) {
    await onFailure(claimed, token, deps, error)
  }
}
