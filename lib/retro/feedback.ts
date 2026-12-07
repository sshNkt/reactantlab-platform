/** The retro form (ТЗ дашборд, «Ретро»): four optional answers; Skip saves an empty mark. */

export const MAX_ANSWER_LENGTH = 2000

/** Stored codes of "How much of your code did the AI assistant write?"; labels (0–25% …) come from the copy, in the same order. */
export const AI_SHARE_CODES = ["0-25", "25-50", "50-75", "75-100"] as const
export type AiShare = (typeof AI_SHARE_CODES)[number]

export type FeedbackAnswers = { useful: string | null; stuck: string | null; ai_share: AiShare | null; learned: string | null }

export type FeedbackInput = { intent: unknown; sprintRunId: unknown; useful: unknown; stuck: unknown; aiShare: unknown; learned: unknown }

export type FeedbackRequest =
  | { ok: true; sprintRunId: string; skipped: false; answers: FeedbackAnswers }
  | { ok: true; sprintRunId: string; skipped: true; answers: FeedbackAnswers }
  | { ok: false }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMPTY: FeedbackAnswers = { useful: null, stuck: null, ai_share: null, learned: null }

/** Text answer: trimmed, empty = null; too long or not a string = undefined (invalid). */
function text(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed.length > MAX_ANSWER_LENGTH) return undefined
  return trimmed === "" ? null : trimmed
}

/**
 * Validates the form on the server. Skip ignores the answers and saves an empty mark. Send needs at least one filled answer;
 * a text over the limit, an AI share outside the list or a malformed run id is invalid.
 */
export function parseFeedback(input: FeedbackInput): FeedbackRequest {
  if (typeof input.sprintRunId !== "string" || !UUID.test(input.sprintRunId)) return { ok: false }
  const sprintRunId = input.sprintRunId
  if (input.intent === "skip") return { ok: true, sprintRunId, skipped: true, answers: EMPTY }
  if (input.intent !== "send") return { ok: false }

  const useful = text(input.useful)
  const stuck = text(input.stuck)
  const learned = text(input.learned)
  if (useful === undefined || stuck === undefined || learned === undefined) return { ok: false }

  let ai_share: AiShare | null = null
  if (input.aiShare !== null && input.aiShare !== undefined && input.aiShare !== "") {
    if (typeof input.aiShare !== "string" || !(AI_SHARE_CODES as readonly string[]).includes(input.aiShare)) return { ok: false }
    ai_share = input.aiShare as AiShare
  }
  if (useful === null && stuck === null && learned === null && ai_share === null) return { ok: false }
  return { ok: true, sprintRunId, skipped: false, answers: { useful, stuck, ai_share, learned } }
}

export type FeedbackStore = {
  /** The run's owner and completion; null when there is no such run. */
  getRun(userId: string, sprintRunId: string): Promise<{ user_id: string; completed_at: string | null } | null>
  /** Insert; an answer already stored for the run (unique sprint_run_id) is kept and is not an error. */
  insertFeedback(row: { user_id: string; sprint_run_id: string; skipped: boolean } & FeedbackAnswers): Promise<void>
}

export type SaveFeedbackResult = { status: "saved" | "skipped" } | { status: "invalid" } | { status: "forbidden" }

/** Saves the retro answers of `userId`: the run must be theirs and finished. A repeat is not an error (the first answer stays). */
export async function saveRetroFeedback(store: FeedbackStore, userId: string, input: FeedbackInput): Promise<SaveFeedbackResult> {
  const request = parseFeedback(input)
  if (!request.ok) return { status: "invalid" }
  const run = await store.getRun(userId, request.sprintRunId)
  if (!run || run.user_id !== userId || run.completed_at === null) return { status: "forbidden" }
  await store.insertFeedback({ user_id: userId, sprint_run_id: request.sprintRunId, skipped: request.skipped, ...request.answers })
  return { status: request.skipped ? "skipped" : "saved" }
}
