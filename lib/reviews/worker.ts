import { WORKING_STATUSES } from "@/lib/tickets/types"
import { logError } from "@/lib/tickets/errors"
import { splitRepoName, type RepoRef } from "@/lib/tickets/github"
import { decideAi } from "./ai-step"
import { LEASE_SECONDS, MAX_DIFF_DOWNLOAD_BYTES } from "./config"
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

/**
 * The approve is posted once: a stored id wins; else our own APPROVED review of exactly this commit that is on the PR already is adopted
 * (the worker may have died after the POST); else it is posted for `row.head_sha` (commit_id is always sent, see ReviewGithub.approve).
 */
async function ensureApproved(deps: ReviewDeps, row: ReviewRow, target: Target, comment: string | null): Promise<number> {
  if (row.github_review_id !== null) return row.github_review_id
  const bot = await deps.bot()
  const reviews = await deps.github.listReviews(target.repo, target.pr)
  const own = reviews.find((r) => r.state === "APPROVED" && r.commitId === row.head_sha && r.authorId === bot.id)
  if (own) return own.id
  return deps.github.approve(target.repo, target.pr, row.head_sha, comment)
}

async function processReview(id: string, deps: ReviewDeps): Promise<void> {
  const row = await deps.store.claim(id, LEASE_SECONDS)
  if (!row || row.lease_token === null) return
  const token = row.lease_token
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
  // The AI result is stored BEFORE any GitHub write; this write is also the last check of the lease before the approve.
  if (!(await write(decision.patch))) return
  const reviewId = await ensureApproved(deps, row, target, decision.comment)
  await write({ status: "done", github_review_id: reviewId })
}

/**
 * Background review of one pending record. Never throws; logs only codes (no provider text, diff or comment).
 * Does nothing while the pipeline is off (REVIEW_PIPELINE_LIVE). A failure leaves the row pending with its lease: it is taken again
 * when the lease expires (the cron drain), and the claims are counted (MAX_ATTEMPTS).
 * Documentation: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request , https://docs.github.com/en/rest/pulls/reviews
 */
export async function runReview(id: string, deps: ReviewDeps): Promise<void> {
  if (!deps.live) return
  try {
    await processReview(id, deps)
  } catch (error) {
    logError("review failed", error, "reviews")
  }
}
