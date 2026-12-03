import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { WORKING_STATUSES } from "@/lib/tickets/types"
import { logError } from "@/lib/tickets/errors"
import { DEFAULT_BRANCH, splitRepoName, type RepoRef } from "@/lib/tickets/github"
import { isOwnPull } from "@/lib/tickets/link"
import type { ReviewDeps, ReviewRow, ReviewTicket } from "./types"

export type Target = { repo: RepoRef; pr: number }

/** The review still describes the PR: the grade pair, the head and the ticket are the current ones, and the PR on GitHub is open at that head, goes into the default branch and comes from the learner's own repository (as in processGradeRun). Null = no action is due. */
export async function currentTarget(deps: ReviewDeps, row: ReviewRow, ticket: ReviewTicket | null): Promise<Target | null> {
  const result = ticket?.testsResult
  if (!ticket || !result || row.verdict !== "approve") return null
  if (!WORKING_STATUSES.includes(ticket.status) || ticket.headSha !== row.head_sha || ticket.prNumber === null) return null
  if (result.head_sha !== row.head_sha || result.run.id !== row.grade_run_id || result.run.attempt !== row.grade_run_attempt) return null
  const repo = splitRepoName(ticket.repo)
  if (!repo) return null
  const pull = await deps.github.getPull(repo, ticket.prNumber)
  if (!pull || pull.state !== "open" || pull.headSha !== row.head_sha) return null
  if (pull.baseRef !== DEFAULT_BRANCH || !isOwnPull({ run: { repo_id: ticket.repoId } }, pull)) return null
  return { repo, pr: ticket.prNumber }
}

/** The id of our own APPROVED review of exactly this commit that is already on the PR (the worker may have died after the POST), else null. */
export async function findOwnApprove(deps: ReviewDeps, row: ReviewRow, target: Target): Promise<number | null> {
  const bot = await deps.bot()
  const reviews = await deps.github.listReviews(target.repo, target.pr)
  return reviews.find((r) => r.state === "APPROVED" && r.commitId === row.head_sha && r.authorId === bot.id)?.id ?? null
}

/** The feed line "Ana approved SLOT-NNN" for the approved commit (called only when the GitHub review id differs from the stored one; the line itself is unique per ticket run and commit). A failure is logged and never fails the review. */
export async function recordApprovedSafely(deps: ReviewDeps, ticket: ReviewTicket, headSha: string): Promise<void> {
  try {
    await deps.store.recordApproved(ticket, headSha)
  } catch (error) {
    if (await logUnlessUserGone(error, ticket.userId, "review")) return
    logError("review feed line failed", error, "reviews")
  }
}
