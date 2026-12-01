import type { ReviewDetail, RubricKey as UiRubricKey, RubricLevel } from "@/lib/dashboard/types"
import type { CurrentReview } from "./read"
import { isLevel, isRubricKey, RUBRIC_KEYS, type Level, type RubricKey } from "./rubrics"
import { isGradeBlockReason, type GradeBlockReason } from "@/lib/tickets/types"

// Pure: what the ticket screen shows of Ana's review. No I/O; the data comes from lib/reviews/read.ts.

const UI_KEY: Record<RubricKey, UiRubricKey> = {
  edge_cases: "edgeCases",
  structure: "structure",
  readability: "readability",
  robustness: "robustness",
  fits_codebase: "fitsCodebase",
}
const UI_LEVEL: Record<Level, RubricLevel> = { good: "good", could_improve: "improve", needs_attention: "attention" }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

/**
 * `reviews.rubric_scores` -> what the screen shows. Needs a non-empty summary and all five rubrics with a known level; remarks of an
 * unknown rubric or without text are left out. Anything else (a record from an older format, a hand edit) is null: the screen shows only the header.
 * Never reads the comment of the PR: only summary, remarks and rubrics.
 */
export function toReviewDetail(scores: unknown): ReviewDetail | null {
  if (!isObject(scores) || typeof scores.summary !== "string" || scores.summary.trim() === "" || !isObject(scores.rubrics)) return null
  const rubrics: ReviewDetail["rubrics"][number][] = []
  for (const key of RUBRIC_KEYS) {
    const entry = scores.rubrics[key]
    if (!isObject(entry) || !isLevel(entry.level)) return null
    rubrics.push({ key: UI_KEY[key], level: UI_LEVEL[entry.level], comment: typeof entry.note === "string" ? entry.note : "" })
  }
  const remarks = Array.isArray(scores.remarks)
    ? scores.remarks.flatMap((r): ReviewDetail["remarks"][number][] =>
        isObject(r) && isRubricKey(r.rubric) && typeof r.text === "string" && r.text.trim() !== "" ? [{ rubric: UI_KEY[r.rubric], text: r.text }] : [],
      )
    : []
  return { summary: scores.summary, remarks, rubrics }
}

/** Why an approved review has no analysis, as a note under the header. */
export type ApprovedNote = "limit" | "offline" | "too-big"

export type ReviewCardState =
  /** No card: no record, red tests, a stale or Kai's PR. */
  | { kind: "none" }
  /** Green tests, the review is not finished yet. */
  | { kind: "pending" }
  /** The worker gave up (close_reason gave_up). */
  | { kind: "gave-up" }
  /** Hard block (RL-30: a secret, tests or CI changed, files outside the ticket); the text comes from the report of the same head. */
  | { kind: "blocked"; at: string; reason: GradeBlockReason }
  /** Approved by the tests: with Ana's analysis, with a note, or the header alone (error, stub, an analysis that cannot be read). */
  | { kind: "approved"; at: string; detail: ReviewDetail | null; note: ApprovedNote | null }

const NOTES: Partial<Record<NonNullable<CurrentReview["aiOutcome"]>, ApprovedNote>> = { limit: "limit", budget: "offline", too_large: "too-big" }

/** The state of the card from the review of the ticket's current head. Only close_reason = 'gave_up' means gave up (never a guess from other fields). */
export function cardStateOf(review: CurrentReview | null): ReviewCardState {
  if (!review) return { kind: "none" }
  if (review.closeReason === "gave_up") return { kind: "gave-up" }
  if (review.closeReason !== null) return { kind: "none" }
  if (review.verdict === "changes_requested") {
    return review.status === "done" && isGradeBlockReason(review.blockReason) ? { kind: "blocked", at: review.updatedAt, reason: review.blockReason } : { kind: "none" }
  }
  if (review.status === "pending") return { kind: "pending" }
  const detail = review.analysis ? toReviewDetail(review.analysis.rubricScores) : null
  return { kind: "approved", at: review.updatedAt, detail, note: review.aiOutcome ? (NOTES[review.aiOutcome] ?? null) : null }
}

/** What Home reads of the review of the current head: the bot's approve (state 8) and a review that gave up. `prOpen`: a PR is linked and the ticket is not merged. */
export function homeSignals(review: CurrentReview | null, prOpen: boolean): { approved: boolean; reviewGaveUp: boolean } {
  const approved = review !== null && prOpen && review.closeReason === null && review.status === "done" && review.verdict === "approve" && review.githubReviewId !== null
  return { approved, reviewGaveUp: review?.closeReason === "gave_up" }
}
