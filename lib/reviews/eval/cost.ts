// Cost helpers of the evaluation (criterion 8 and the budget). Pure.
import { computeCostUsd, estimateCostUsd, type ModelId, type Usage } from "../../ai/pricing-core.ts"
import type { ReviewRequest } from "../prompt.ts"

/** Same value as BYTES_PER_TOKEN_ESTIMATE in lib/ai/config.ts (production). Conservative: real code takes about 3 bytes per token and Cyrillic or CJK more tokens per character than that, so 2 bytes per token overestimates the input. */
export const BYTES_PER_TOKEN_ESTIMATE = 2

const bytes = (text: string): number => Buffer.byteLength(text, "utf8")

/** UTF-8 bytes of the request, not characters: a Cyrillic or CJK character is 2-3 bytes and costs more than one ASCII character. */
export const requestBytes = (req: ReviewRequest): number => bytes(req.cacheablePrefix) + bytes(req.system) + req.messages.reduce((n, m) => n + bytes(m.content), 0)

/**
 * Worst case of one call before it is made: the input by UTF-8 length at the dearer input rate, the whole `maxTokens` as output.
 * It is an estimate, not a bound: the budget stop compares `spent + worst` with the budget, so the real spend may pass the budget
 * by at most one call (the one whose real cost is above its estimate).
 */
export const worstCaseUsd = (model: ModelId, req: ReviewRequest, maxTokens: number): number =>
  estimateCostUsd(model, Math.ceil(requestBytes(req) / BYTES_PER_TOKEN_ESTIMATE), maxTokens)

export const costOf = (model: ModelId, usage: Usage): number => computeCostUsd(model, usage)

export const mean = (xs: ReadonlyArray<number>): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length)

/** Share of the prompt that came from the cache: cacheRead / (input + cacheRead + cacheWrite). */
export function cacheShare(allUsages: ReadonlyArray<Usage>): number | null {
  // A usage that is not numeric (counted at the worst case by run.ts) would make the share NaN: it is left out.
  const usages = allUsages.filter((u) => [u.input, u.cacheRead, u.cacheWrite].every(Number.isFinite))
  const read = usages.reduce((n, u) => n + u.cacheRead, 0)
  const total = usages.reduce((n, u) => n + u.input + u.cacheRead + u.cacheWrite, 0)
  return total === 0 ? null : read / total
}

export const SPRINT_TICKETS = 3
export const PUSHES_MAIN = 2
export const PUSHES_RANGE = [1, 2, 3] as const

/** First sprint: 3 tickets, the first push is a first review, every next push a repeated one (as 08b). */
export const sprintCostUsd = (first: number, repeat: number, pushes: number): number => SPRINT_TICKETS * (first + (pushes - 1) * repeat)
