import { expect, it } from "vitest"
import { MAX_OUTPUT_TOKENS, PURPOSE_MODELS } from "@/lib/ai/config"
import { EVAL_MAX_TOKENS, EVAL_MODEL } from "@/lib/reviews/eval-config"

it("the review-eval script uses the model and max_tokens of the real review", () => {
  expect(EVAL_MODEL).toBe(PURPOSE_MODELS.review)
  expect(EVAL_MAX_TOKENS).toBe(MAX_OUTPUT_TOKENS.review)
})
