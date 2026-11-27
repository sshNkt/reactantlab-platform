import "server-only"
import type { ModelId } from "./pricing"

export type AiPurpose = "review" | "chat" | "standup" | "memory" | "retro"

/** Purposes of the journal are shared; the owner switched AI off for standup, memory and retro (RL-10, RL-11, RL-13b: no AI in the retro either), so they have no model. */
export const PURPOSE_MODELS: Record<AiPurpose, ModelId | null> = {
  review: "claude-sonnet-5-5",
  chat: "claude-haiku-5-5",
  standup: null,
  memory: null,
  retro: null,
}

/** Per ticket run: reviews by Ana and messages to Kai. */
export const TICKET_LIMITS = { review: 5, chat: 15 } as const

/** Month is the UTC calendar month (decided in the migration). */
export const GLOBAL_MONTHLY_BUDGET_USD = 50
export const USER_MONTHLY_BUDGET_USD = 5
/** At this share of the global budget a warning is logged (RL-20 will notify). 100% is a hard stop. */
export const BUDGET_WARN_RATIO = 0.8

/** An unfinished reservation older than this stops using up a per-ticket review/message. It still counts toward the budget at its estimate. */
export const STALE_RESERVATION_MINUTES = 15

/**
 * Output caps. For Sonnet 5.5 reasoning is billed as output and counts toward max_tokens, so the review cap leaves room for
 * it above the answer (rubric JSON + short comment, about 600 tokens). The worst-case review output costs 4000 * $10 / 1M = $0.04.
 * Chat answers are short; the worst case is 1500 * $0.50 / 1M < $0.001.
 */
export const MAX_OUTPUT_TOKENS: Record<AiPurpose, number> = {
  review: 4000,
  chat: 1500,
  standup: 0,
  memory: 0,
  retro: 0,
}

export const CALL_TIMEOUT_MS: Record<AiPurpose, number> = {
  review: 60_000,
  chat: 30_000,
  standup: 0,
  memory: 0,
  retro: 0,
}

/**
 * Input caps in tokens. Haiku 5.5 costs 5x above 100 000 prompt tokens, so the cap keeps a margin under it (the estimate
 * is by characters, so it is not exact). Sonnet's cap is a sanity limit; the budget check also catches oversized prompts.
 */
export const MAX_INPUT_TOKENS: Record<ModelId, number> = {
  "claude-haiku-5-5": 90_000,
  "claude-sonnet-5-5": 200_000,
}

/** Conservative: code and non-English text give fewer characters per token than prose, so fewer here means more tokens. */
export const CHARS_PER_TOKEN_ESTIMATE = 3
