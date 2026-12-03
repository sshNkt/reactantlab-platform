// Pure (no server-only): scripts/review-eval.ts loads it under plain node. lib/ai/pricing.ts re-exports everything.
/**
 * Prices in USD per 1M tokens. Checked against the provider pages on PRICES_VERIFIED_AT; re-check before changing a model.
 * https://platform.claude.com/docs/en/about-claude/pricing
 * https://platform.claude.com/docs/en/models/sonnet-5-5/overview
 */
export const PRICES_VERIFIED_AT = "2026-11-26"

export type ModelId = "claude-sonnet-5-5" | "claude-haiku-5-5"

export interface Usage {
  /** Uncached input tokens (the `input_tokens` field of the API: it does not include cache reads or writes). */
  input: number
  cacheRead: number
  /** Tokens written to the 5-minute cache. */
  cacheWrite: number
  /** Output tokens, including reasoning (billed as output). */
  output: number
}

interface Price {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** Haiku 5.5: the whole request is priced by the size of the whole prompt (input + cache read + cache write). */
export const HAIKU_LONG_PROMPT_TOKENS = 100_000

const SONNET_5_5: Price = { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 }
const HAIKU_5_5_SHORT: Price = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }
const HAIKU_5_5_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }

const PER_MILLION = 1_000_000

function priceFor(model: ModelId, promptTokens: number): Price {
  if (model === "claude-sonnet-5-5") return SONNET_5_5
  return promptTokens > HAIKU_LONG_PROMPT_TOKENS ? HAIKU_5_5_LONG : HAIKU_5_5_SHORT
}

/** Actual cost of a finished request. */
export function computeCostUsd(model: ModelId, usage: Usage): number {
  const price = priceFor(model, usage.input + usage.cacheRead + usage.cacheWrite)
  return (
    (usage.input * price.input +
      usage.cacheRead * price.cacheRead +
      usage.cacheWrite * price.cacheWrite +
      usage.output * price.output) /
    PER_MILLION
  )
}

/**
 * Upper estimate for a reservation: every input token at the dearer of the plain and cache-write rates, and the full
 * `maxOutputTokens` of output. Never below the actual cost of a request within these bounds.
 */
export function estimateCostUsd(model: ModelId, inputTokensEstimate: number, maxOutputTokens: number): number {
  const price = priceFor(model, inputTokensEstimate)
  const inputRate = Math.max(price.input, price.cacheWrite)
  return (inputTokensEstimate * inputRate + maxOutputTokens * price.output) / PER_MILLION
}
