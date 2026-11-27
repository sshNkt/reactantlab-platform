import { buildPrBody } from "./pr-body.ts"
import { parseReview } from "./parse.ts"
import { buildReviewRequest } from "./prompt.ts"
import type { ReviewPrompt } from "./types"

/** The real prompt of Ana's review: the request, the reading of the answer, and the comment of the pull request built from it. */
export const anaReviewPrompt: ReviewPrompt = {
  build: buildReviewRequest,
  parse(text, ctx) {
    const parsed = parseReview(text, ctx)
    if (!parsed) return null
    return { comment: buildPrBody(parsed), rubricScores: { v: 1, rubrics: parsed.rubrics, summary: parsed.summary, remarks: parsed.remarks, previous: ctx.previous === true } }
  },
}
