import type { CallAiResult } from "@/lib/ai/call-ai"
import { MAX_ATTEMPTS, MAX_REVIEW_DIFF_BYTES } from "./config"
import { byteLength, filterLockfiles } from "./diff"
import { sha256Hex } from "./hash"
import type { ParseContext } from "./parse"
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
 * 1. the diff is too large to download: too_large, no call;
 * 2. the diff without lock files is above MAX_REVIEW_DIFF_BYTES: too_large, no call;
 * 3. this review already has Ana's text for exactly this diff (same hash): keep it, no call;
 * 3b. the stored outcome is "error" of a paid call (ai_call_id set) for exactly this diff: kept, no call;
 * 4. another review of the same ticket run has a text for this diff (the same code at another commit): reuse it, no call;
 * 5. after MAX_ATTEMPTS claims that did not finish, or without the ticket content: error, no call;
 * 6. callAi(review). Any refusal or failure only means no comment: the learner is approved by the tests (reviewAction in lib/ai/review-outcome.ts).
 * "disabled" (the owner switched the review purpose off) is recorded as "stub": AI is not available by configuration, as with the stub client,
 * it is not a failure to alert on. "skipped" is never asked for here; if it arrives it is "error".
 */
export async function decideAi(deps: ReviewDeps, row: ReviewRow, ticket: ReviewTicket, diff: DiffResult): Promise<AiDecision> {
  if (diff.kind === "too_large") return withoutText("too_large", null)
  const hash = sha256Hex(diff.text)
  const reviewDiff = filterLockfiles(diff.text)
  if (byteLength(reviewDiff) > MAX_REVIEW_DIFF_BYTES) return withoutText("too_large", hash)
  if (isFinished(row.ai_outcome) && row.diff_hash === hash) return { patch: { diff_hash: hash }, comment: row.comment }
  // RL-25: a paid answer that could not be parsed was stored with its call id: for the same diff it is not paid for again.
  if (row.ai_outcome === "error" && row.ai_call_id !== null && row.diff_hash === hash) return { patch: { diff_hash: hash }, comment: null }

  const earlier = await deps.store.findReusable(row.ticket_run_id, hash, row.id)
  if (earlier?.comment) {
    return {
      patch: { ai_outcome: "reused", reused_from: earlier.reused_from ?? earlier.id, comment: earlier.comment, rubric_scores: earlier.rubric_scores, diff_hash: hash, ai_call_id: null },
      comment: earlier.comment,
    }
  }
  if (row.attempts > MAX_ATTEMPTS) return withoutText("error", hash)
  const content = await deps.store.loadTicketContent(row.ticket_run_id)
  if (!content) return withoutText("error", hash)
  const previous = await deps.store.findPreviousAnalysis(row.ticket_run_id, row.id)
  // `deps.memory` (loadMemoryBlock) never throws: a failed read is an empty memory.
  const memory = (await deps.memory?.(row.user_id)) ?? ""

  const result = await deps.callAi({
    purpose: "review",
    userId: row.user_id,
    sprintRunId: ticket.sprintRunId,
    ticketRunId: row.ticket_run_id,
    ...deps.prompt.build({ ticket: content, diff: reviewDiff, previous, memory }),
  })
  return interpret(deps, result, hash, { reviewNotes: content.reviewNotes, diff: reviewDiff, previous: previous !== null })
}

function interpret(deps: ReviewDeps, result: CallAiResult, hash: string, ctx: ParseContext): AiDecision {
  switch (result.kind) {
    case "ok": {
      if (result.provider === "stub") {
        warnStubInProduction(deps.env)
        return withoutText("stub", hash, result.callId)
      }
      const analysis = deps.prompt.parse(result.text, ctx)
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
    case "error":
      // The metric of a cut answer (RL-09): output_tokens is in the journal (supabase/queries/review-truncation.sql), the code is logged here.
      if (result.code === "max_tokens") console.warn("[reviews] ai_incomplete code=max_tokens")
      // A paid but unusable answer (cut, refused, empty; a timeout the provider may have billed) keeps its call id: not paid for again for this diff.
      return withoutText("error", hash, result.callId ?? null)
    default:
      return withoutText("error", hash)
  }
}
