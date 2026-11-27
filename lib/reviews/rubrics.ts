// Pure: shared by the prompt, the parser and the stores. Imports carry the .ts extension so that scripts/review-eval.ts runs under plain node.

export const RUBRIC_KEYS = ["edge_cases", "structure", "readability", "robustness", "fits_codebase"] as const
export type RubricKey = (typeof RUBRIC_KEYS)[number]

export const RUBRIC_LABELS: Record<RubricKey, string> = {
  edge_cases: "Edge cases",
  structure: "Structure",
  readability: "Readability",
  robustness: "Robustness",
  fits_codebase: "Fits the codebase",
}

export const LEVELS = ["good", "could_improve", "needs_attention"] as const
export type Level = (typeof LEVELS)[number]

export type Remark = { rubric: RubricKey; text: string }
export type RubricEntry = { level: Level; note: string }

/** What the parser returns. */
export type ParsedReview = { summary: string; remarks: Remark[]; rubrics: Record<RubricKey, RubricEntry> }

/**
 * `reviews.rubric_scores` of a review with Ana's text (version 1). `previous`: a <previous_review> block was in the request for this answer (for RL-19);
 * records written before it existed have no such key, so readers treat it as optional. A reused review copies the record of its source as it is.
 */
export type RubricScores = { v: 1; rubrics: Record<RubricKey, RubricEntry>; summary: string; remarks: Remark[]; previous: boolean }

/** `rubric_scores` as read from the database: records written before the flag existed have no `previous`. */
export type StoredRubricScores = Omit<RubricScores, "previous"> & { previous?: boolean }

/** What Ana said last time on this ticket run: given back to the model as data on a repeated review. */
export type PreviousReview = { summary: string; remarks: Remark[] }

export const isRubricKey = (v: unknown): v is RubricKey => typeof v === "string" && (RUBRIC_KEYS as readonly string[]).includes(v)
export const isLevel = (v: unknown): v is Level => typeof v === "string" && (LEVELS as readonly string[]).includes(v)

/** Valid remarks of an unknown value; anything else is dropped. */
export function toRemarks(raw: unknown): Remark[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((r): Remark[] => {
    if (typeof r !== "object" || r === null) return []
    const { rubric, text } = r as { rubric?: unknown; text?: unknown }
    return isRubricKey(rubric) && typeof text === "string" && text.trim() !== "" ? [{ rubric, text }] : []
  })
}

/** The previous review out of a stored `rubric_scores`: null unless it has a non-empty summary. */
export function previousFromScores(scores: unknown): PreviousReview | null {
  if (typeof scores !== "object" || scores === null || Array.isArray(scores)) return null
  const { summary, remarks } = scores as { summary?: unknown; remarks?: unknown }
  if (typeof summary !== "string" || summary.trim() === "") return null
  return { summary, remarks: toRemarks(remarks) }
}

/** Ticket text as the review prompt needs it. `reviewNotes` is internal: server only, never to the browser. */
export type TicketContent = {
  code: string
  title: string
  description: string
  acceptanceCriteria: ReadonlyArray<{ id: string; text: string }>
  reviewNotes: string | null
}

/** Criteria `[{id, text}]` of `tickets.acceptance_criteria` (jsonb); an entry of another shape is dropped. */
export function toCriteria(raw: unknown): TicketContent["acceptanceCriteria"] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((c): { id: string; text: string }[] => {
    if (typeof c !== "object" || c === null) return []
    const { id, text } = c as { id?: unknown; text?: unknown }
    return typeof id === "string" && typeof text === "string" ? [{ id, text }] : []
  })
}
