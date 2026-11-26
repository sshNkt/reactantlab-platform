/** A message of the student: longer is refused on the server (and the field stops at it). */
export const MAX_MESSAGE_CHARS = 2000

/** Most recent chat messages sent to the model; older ones are dropped. 15 answers fit twice over. */
export const HISTORY_MAX_MESSAGES = 30
/**
 * Characters of the whole request (instruction, ticket, history, new message) kept under this by dropping the oldest history.
 * callAi refuses above 90 000 tokens (estimated at 3 characters per token = 270 000); this leaves a wide margin.
 */
export const REQUEST_CHAR_BUDGET = 150_000

/** Ticket text and test details in the request are clipped, so a huge description or log line cannot fill the budget. */
export const DESCRIPTION_MAX_CHARS = 6000
export const CRITERION_MAX_CHARS = 400
export const CRITERIA_MAX = 30
