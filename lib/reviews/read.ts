import type { ReviewDetail } from "@/lib/dashboard/types"
import type { TestsResult } from "@/lib/tickets/types"
import { cardStateOf, homeSignals, toReviewDetail, type ReviewCardState } from "./screen"
import type { ReviewStore, ReviewViewRow } from "./types"

export type CurrentReview = {
  id: string
  headSha: string
  status: ReviewViewRow["status"]
  verdict: ReviewViewRow["verdict"]
  blockReason: ReviewViewRow["block_reason"]
  aiOutcome: ReviewViewRow["ai_outcome"]
  githubReviewId: number | null
  /** The review this one is a copy of (ai_outcome reused); its analysis is the current one, so it is not an "earlier" one. */
  reusedFrom: string | null
  closeReason: ReviewViewRow["close_reason"]
  updatedAt: string
  /** Ana's text and rubric: only for an approved, finished review whose AI part is ok or reused and whose grade run is the current one. Otherwise null. */
  analysis: { comment: string; rubricScores: Record<string, unknown> } | null
}

type TicketView = { id: string; head_sha: string | null; tests_result: Pick<TestsResult, "run"> | null }

/** Pure: the review row as the screen may see it. A stored comment of a changes_requested review is kept in the database but never handed out. */
export function toCurrentReview(row: ReviewViewRow, ticket: Pick<TicketView, "tests_result">): CurrentReview {
  const run = ticket.tests_result?.run
  const showsAnalysis =
    row.status === "done" &&
    row.verdict === "approve" &&
    (row.ai_outcome === "ok" || row.ai_outcome === "reused") &&
    row.comment !== null &&
    run !== undefined &&
    run.id === row.grade_run_id &&
    run.attempt === row.grade_run_attempt
  return {
    id: row.id,
    headSha: row.head_sha,
    status: row.status,
    verdict: row.verdict,
    blockReason: row.block_reason,
    aiOutcome: row.ai_outcome,
    githubReviewId: row.github_review_id,
    reusedFrom: row.reused_from,
    closeReason: row.close_reason,
    updatedAt: row.updated_at,
    analysis: showsAnalysis ? { comment: row.comment as string, rubricScores: row.rubric_scores } : null,
  }
}

/** The review of the ticket at its current head commit (only the columns of ReviewViewRow are selected); null without a head or a record. Screens never start a review. */
export async function currentReview(store: Pick<ReviewStore, "findForHead">, userId: string, ticket: TicketView): Promise<CurrentReview | null> {
  if (ticket.head_sha === null) return null
  const row = await store.findForHead(userId, ticket.id, ticket.head_sha)
  return row ? toCurrentReview(row, ticket) : null
}

export type EarlierReview = { id: string; at: string; detail: ReviewDetail }
/**
 * `recorded`: a review row exists for the current head (false until the record of the counted run is written).
 * `approvedOnGithub` (RL-66): the bot's approve of the current head stands on GitHub (a finished approving review with a `github_review_id`).
 */
export type ReviewScreen = { state: ReviewCardState; earlier: EarlierReview[]; recorded: boolean; approvedOnGithub: boolean }

/** Earlier reviews shown folded: at most this many. */
export const EARLIER_LIMIT = 10

/**
 * What the ticket screen needs of the reviews (server only, narrow selects): the card state of the current head, and the earlier finished
 * reviews of the same ticket run with an analysis of their own (not copies: the current review and the one it was copied from are left out). The comment of the PR is never loaded here.
 */
export async function loadReviewScreen(store: Pick<ReviewStore, "findForHead" | "listEarlierAnalyses">, userId: string, ticket: TicketView): Promise<ReviewScreen> {
  const current = await currentReview(store, userId, ticket)
  const rows = await store.listEarlierAnalyses(userId, ticket.id, [current?.id, current?.reusedFrom].filter((id): id is string => typeof id === "string"), EARLIER_LIMIT)
  const earlier = rows.flatMap((r): EarlierReview[] => {
    const detail = toReviewDetail(r.rubricScores)
    return detail ? [{ id: r.id, at: r.updatedAt, detail }] : []
  })
  return { state: cardStateOf(current), earlier, recorded: current !== null, approvedOnGithub: homeSignals(current, true).approved }
}
