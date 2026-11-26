import { MAX_ATTEMPTS } from "./config"
import { sha256Hex } from "./hash"
import { warnStubInProduction } from "./stub-warning"
import type { AiOutcome, DiffResult, ReviewDeps, ReviewPatch, ReviewRow, ReviewTicket } from "./types"

/** What the AI part decided: the patch to store (before any GitHub call) and the comment to use as the body of the approve. */
export type AiDecision = { patch: ReviewPatch; comment: string | null }

/** An outcome without a text: any comment stored for an older diff is cleared, so it is never shown for this one. */
const withoutText = (outcome: AiOutcome, diffHash: string | null, aiCallId: string | null = null): AiDecision => ({
  patch: { ai_outcome: outcome, comment: null, rubric_scores: {}, diff_hash: diffHash, ai_call_id: aiCallId },
  comment: null,
})

const isFinished = (o: AiOutcome | null): boolean => o === "ok" || o === "reused"

/**
 * The AI part of one review, in order:
 * 1. the diff is too large: too_large, no call;
 * 2. this review already has Ana's text for exactly this diff (same hash): keep it, no call;
 * 3. another review of the same ticket run has a text for this diff (the same code at another commit): reuse it, no call;
 * 4. after MAX_ATTEMPTS claims that did not finish: error, no call;
 * 5. callAi(review). Any refusal or failure only means no comment: the learner is approved by the tests (reviewAction in lib/ai/review-outcome.ts).
 * "disabled" (the owner switched the review purpose off) is recorded as "stub": AI is not available by configuration, as with the stub client,
 * it is not a failure to alert on. "skipped" is never asked for here; if it arrives it is "error".
 */
export async function decideAi(deps: ReviewDeps, row: ReviewRow, ticket: ReviewTicket, diff: DiffResult): Promise<AiDecision> {
  if (diff.kind === "too_large") return withoutText("too_large", null)
  const hash = sha256Hex(diff.text)
  if (isFinished(row.ai_outcome) && row.diff_hash === hash) return { patch: { diff_hash: hash }, comment: row.comment }

  const earlier = await deps.store.findReusable(row.ticket_run_id, hash, row.id)
  if (earlier?.comment) {
    return {
      patch: { ai_outcome: "reused", reused_from: earlier.id, comment: earlier.comment, rubric_scores: earlier.rubric_scores, diff_hash: hash, ai_call_id: null },
      comment: earlier.comment,
    }
  }
  if (row.attempts > MAX_ATTEMPTS) return withoutText("error", hash)

  const result = await deps.callAi({
    purpose: "review",
    userId: row.user_id,
    sprintRunId: null,
    ticketRunId: row.ticket_run_id,
    ...deps.prompt.build({ ticketRunId: row.ticket_run_id, ticketCode: ticket.code, diff: diff.text }),
  })
  switch (result.kind) {
    case "ok": {
      if (result.provider === "stub") {
        warnStubInProduction(deps.env)
        return withoutText("stub", hash, result.callId)
      }
      const analysis = deps.prompt.parse(result.text)
      if (!analysis) return withoutText("error", hash, result.callId)
      return {
        patch: { ai_outcome: "ok", comment: analysis.comment, rubric_scores: analysis.rubricScores, diff_hash: hash, ai_call_id: result.callId, reused_from: null },
        comment: analysis.comment,
      }
    }
    case "limit":
      return withoutText("limit", hash)
    case "budget":
      return withoutText("budget", hash)
    case "too_large":
      return withoutText("too_large", hash)
    case "disabled":
      return withoutText("stub", hash)
    default:
      return withoutText("error", hash)
  }
}
