import type { ReviewPrompt } from "./types"

/** Placeholder until RL-09 step 4 (the real prompt and the parsing of the answer). Never used while REVIEW_PIPELINE_LIVE is false. */
export const stubReviewPrompt: ReviewPrompt = {
  build: ({ diff }) => ({
    cacheablePrefix: "RL-09 step 3 placeholder prompt.",
    system: "Placeholder: the real review prompt is not written yet.",
    messages: [{ role: "user", content: diff }],
  }),
  parse: (text) => (text.trim() === "" ? null : { comment: text, rubricScores: {} }),
}
