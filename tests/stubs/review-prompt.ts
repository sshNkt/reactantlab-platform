import type { ReviewPrompt } from "@/lib/reviews/types"

/** A trivial prompt for tests of the worker: the text of the answer is the comment (the real one is lib/reviews/ana-prompt.ts, tested on its own). */
export const stubReviewPrompt: ReviewPrompt = {
  build: ({ diff }) => ({ cacheablePrefix: "stub prefix", system: "", messages: [{ role: "user", content: diff }] }),
  parse: (text) => (text.trim() === "" ? null : { comment: text, rubricScores: { v: 1, summary: text, remarks: [], previous: false, rubrics: {} as never } }),
}
