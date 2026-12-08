import type { RatePause } from "@/lib/github/rate-pause"
import type { CallAiParams, CallAiResult } from "@/lib/ai/call-ai"
import type { RepoRef, PullInfo } from "@/lib/tickets/github"
import type { AppBot } from "@/lib/tickets/kai-github"
import type { TestsResult, TicketStatus } from "@/lib/tickets/types"
import type { ParseContext } from "./parse"
import type { PreviousReview, RubricScores, TicketContent } from "./rubrics"

export type ReviewVerdict = "approve" | "changes_requested"
export type BlockReason = "tests_failed" | "tests_or_ci_modified" | "secret_in_code" | "diff_outside_ticket"
export type ReviewStatus = "pending" | "done"
/** Why a row was closed without Ana's review (RL-09 step 6): the worker gave up; the target was no longer current; the PR is Kai's (code_review ticket). */
export type CloseReason = "gave_up" | "stale" | "kai_pr"
export type AiOutcome = "ok" | "reused" | "limit" | "budget" | "error" | "too_large" | "stub"

/** A row of `public.reviews` (supabase/migrations/20261129120000_rl09_reviews.sql); bigint columns are numbers here. */
export type ReviewRow = {
  id: string
  user_id: string
  ticket_run_id: string
  head_sha: string
  grade_run_id: number | null
  grade_run_attempt: number | null
  status: ReviewStatus
  ai_outcome: AiOutcome | null
  diff_hash: string | null
  reused_from: string | null
  comment: string | null
  rubric_scores: Record<string, unknown>
  verdict: ReviewVerdict
  block_reason: BlockReason | null
  github_review_id: number | null
  close_reason: CloseReason | null
  ai_call_id: string | null
  attempts: number
  lease_until: string | null
  lease_token: string | null
  updated_at: string
  /** Creation of the row (set once; a new grade does not change it). */
  created_at: string
}

/** What a worker may write (never the grade pair, verdict or block_reason: only a new grade changes those). `lease_until` extends the lease together with a write. `attempts` is written only to give back the claim that the GitHub rate limit used up (RL-25); a claim itself is counted by claim_review. */
export type ReviewPatch = Partial<Pick<ReviewRow, "status" | "ai_outcome" | "diff_hash" | "reused_from" | "comment" | "rubric_scores" | "github_review_id" | "ai_call_id" | "lease_until" | "close_reason" | "attempts">>

export type UpsertReviewInput = {
  userId: string
  ticketRunId: string
  headSha: string
  gradeRunId: number
  gradeRunAttempt: number
  verdict: ReviewVerdict
  blockReason: BlockReason | null
  status: ReviewStatus
}

/** The ticket run as the worker needs it, with the repository of its sprint run. */
export type ReviewTicket = {
  id: string
  userId: string
  sprintRunId: string
  code: string
  status: TicketStatus
  prNumber: number | null
  headSha: string | null
  testsResult: TestsResult | null
  repo: string | null
  /** `sprint_runs.repo_id`: the id of the learner's repository; with it a PR from a fork is told from an own one (isOwnPull). */
  repoId: number | null
  /** RL-17: `sprint_runs.access_revoked_at` is set (access taken away, repository archived): no AI call and no write to GitHub. Absent = not set. */
  accessRevoked?: boolean
}

/** The columns the screens may read (no lease, no hashes, no user id). */
export type ReviewViewRow = Pick<
  ReviewRow,
  "id" | "head_sha" | "grade_run_id" | "grade_run_attempt" | "status" | "verdict" | "block_reason" | "ai_outcome" | "comment" | "rubric_scores" | "github_review_id" | "close_reason" | "updated_at" | "reused_from"
>

/** Persistence of reviews. Implementation: ./supabase-store.ts (service role, server only). */
export interface ReviewStore {
  /** `review_upsert_for_grade`: creates the row or moves it to a strictly newer grade run; returns the current row either way. */
  upsertForGrade(input: UpsertReviewInput): Promise<ReviewRow>
  /** `claim_review`: the row if this call took the lease; null if the row is done, missing or leased by a live worker. */
  claim(id: string, leaseSeconds: number): Promise<ReviewRow | null>
  /** One guarded write: where id, lease_token and status = 'pending'. False = no row matched (the lease was lost or a new grade reset the row). Sets updated_at. */
  update(id: string, leaseToken: string, patch: ReviewPatch): Promise<boolean>
  /** The feed line "Ana approved SLOT-NNN" for a ticket run at a commit; written once per pair (dedupe key `review_approved:<ticket_run_id>:<head_sha>`): a repeat approve of the same commit does nothing, an approve of a new commit gets its own line. */
  recordApproved(ticket: Pick<ReviewTicket, "userId" | "sprintRunId" | "id" | "code">, headSha: string): Promise<void>
  /**
   * Finished reviews with Ana's own text (ai_outcome ok; a reused row is a copy of an analysis that is listed or current) of the ticket run,
   * newest first, except `excludeIds`: only id, time and rubric_scores.
   */
  listEarlierAnalyses(userId: string, ticketRunId: string, excludeIds: readonly string[], limit: number): Promise<EarlierAnalysis[]>
  /** Pushes `lease_until` (the pause before the next claim); guarded like `update` by id, lease_token and status = 'pending'. False = no row matched. */
  setLeaseUntil(id: string, leaseToken: string, until: Date): Promise<boolean>
  /** Another review of the same ticket run with this diff hash, finished by the AI (ok or reused) with a comment. */
  findReusable(userId: string, ticketRunId: string, diffHash: string, excludeId: string): Promise<ReviewRow | null>
  /** RL-38: another review of the same ticket run (any commit) with `ai_outcome` "error" that keeps the id of a paid call (`ai_call_id` set) for this diff hash. */
  findPaidError(userId: string, ticketRunId: string, diffHash: string, excludeId: string): Promise<boolean>
  loadTicket(userId: string, ticketRunId: string): Promise<ReviewTicket | null>
  /** Pending rows with an expired or empty lease, oldest first. */
  listPendingIds(limit: number): Promise<string[]>
  /** The content of the ticket of this run for the prompt (code, text, criteria, internal reviewer notes). Null if the run or ticket is missing. */
  loadTicketContent(userId: string, ticketRunId: string): Promise<TicketContent | null>
  /** Ana's last finished review of this ticket run (ok or reused, with a summary), except `excludeId`. Null if there is none. */
  findPreviousAnalysis(userId: string, ticketRunId: string, excludeId: string): Promise<PreviousReview | null>
  /** The row of the ticket run at this head, only the columns of ReviewViewRow. */
  findForHead(userId: string, ticketRunId: string, headSha: string): Promise<ReviewViewRow | null>
}

export type EarlierAnalysis = { id: string; updatedAt: string; rubricScores: unknown }
export type PullReview = { id: number; state: string; commitId: string | null; authorId: number | null }
export type DiffResult = { kind: "ok"; text: string } | { kind: "too_large" }

/** GitHub as the review worker sees it. Implementation: ./github.ts. */
export interface ReviewGithub {
  getPull(repo: RepoRef, number: number): Promise<PullInfo | null>
  /** The diff of the PR (media type application/vnd.github.diff); `too_large` above `maxBytes` or when GitHub refuses a diff this large. */
  getDiff(repo: RepoRef, number: number, maxBytes: number): Promise<DiffResult>
  listReviews(repo: RepoRef, number: number): Promise<PullReview[]>
  /**
   * Posts an APPROVE review. `commitId` is required and always sent: the review is attached to that commit, so a push after the
   * check cannot get this approve. An empty or invalid sha is refused without a request. Returns the id of the review.
   */
  approve(repo: RepoRef, number: number, commitId: string, body: string | null): Promise<number>
}

export type ReviewPromptInput = { ticket: TicketContent; diff: string; previous: PreviousReview | null; /** The memory block of Ana (RL-11), ready for `system`; absent or empty = none. */ memory?: string }
export type ReviewAnalysis = { comment: string; rubricScores: RubricScores }

/** The prompt of Ana's review and the reading of the answer. Implementation: ./ana-prompt.ts. */
export interface ReviewPrompt {
  /** `diff` is already without lock files. */
  build(input: ReviewPromptInput): Pick<CallAiParams, "cacheablePrefix" | "system" | "messages">
  /** null = the answer cannot be used (the outcome is "error"). */
  parse(text: string, ctx: ParseContext): ReviewAnalysis | null
}

export type ReviewDeps = {
  /** See REVIEW_PIPELINE_LIVE. */
  live: boolean
  store: ReviewStore
  github: ReviewGithub
  /** The bot user of our App: only its own approve counts as already posted. */
  bot: () => Promise<AppBot>
  prompt: ReviewPrompt
  /** RL-11: Ana's memory block for the student's `system`. Must not throw (loadMemoryBlock turns a failed read into ""); absent = no memory. */
  memory?: (userId: string) => Promise<string>
  callAi: (params: CallAiParams) => Promise<CallAiResult>
  env?: Record<string, string | undefined>
  /** The clock of the backoff; the system clock when absent. */
  now?: () => Date
  /**
   * RL-25: the pause after the GitHub rate limit. While it runs no review is claimed (the rows stay pending, no attempt is used up) and the
   * drain stops; a limit caught in a review is saved. Absent: no pause.
   */
  pause?: RatePause
}
