import type { FeedbackState } from "./load"

/**
 * After Send or Skip the form leaves the page, so focus moves to the block that replaces it. Only when the answer was submitted in
 * this page view: a page that opens with the answer already stored must not take focus.
 */
export function shouldFocusAfterAnswer(submittedHere: boolean, feedback: FeedbackState): boolean {
  return submittedHere && feedback !== "none"
}
