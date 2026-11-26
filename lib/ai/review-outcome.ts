import "server-only"
import type { CallAiResult } from "./call-ai"

/**
 * What RL-09 does with the result of a `review` call. The learner never gets stuck on AI:
 * - ok: post Ana's comment;
 * - skipped: the block is deterministic, answer with the template for its block_reason;
 * - anything else (limit, budget, error, disabled, too_large): approve on green tests without an AI comment.
 * This only names the action; the approve itself is RL-09.
 */
export type ReviewAction =
  | { action: "ana_comment"; text: string }
  | { action: "use_template"; reason: string }
  | { action: "approve_on_green_tests" }

export function reviewAction(result: CallAiResult): ReviewAction {
  // A stub answer is not Ana's review.
  if (result.kind === "ok" && result.provider !== "stub") return { action: "ana_comment", text: result.text }
  if (result.kind === "skipped") return { action: "use_template", reason: result.reason }
  return { action: "approve_on_green_tests" }
}
