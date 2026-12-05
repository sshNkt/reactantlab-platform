/** A message of the student: longer is refused on the server (and the field stops at it). */
export const MAX_MESSAGE_CHARS = 2000

/** Most recent chat messages sent to the model; older ones are dropped. 15 answers fit twice over. */
export const HISTORY_MAX_MESSAGES = 30
/**
 * UTF-8 bytes of the whole request (instruction, ticket, memory, history, new message) kept under this by dropping the oldest history.
 * callAi estimates input as bytes / BYTES_PER_TOKEN_ESTIMATE (2) and refuses above 90 000 tokens (180 000 bytes); 150 000 bytes is about 75 000 tokens.
 * Bytes, not characters: 150 000 Cyrillic characters would be 300 000 bytes. Only the history is dropped; the ticket parts are clipped (below)
 * and the new message is at most MAX_MESSAGE_CHARS. The test output block (ids and details of the student's CI output) is not limited in bytes:
 * with 3-byte characters in all 60 rows the request can reach or pass 180 000 bytes, and callAi answers `too_large` before any reservation (nothing
 * is charged). Accepted by the owner on 05.12 (RL-42); for 2-byte Cyrillic the worst case stays under (see tests/chat.test.ts).
 */
export const REQUEST_BYTE_BUDGET = 150_000

/** Ticket text and test details in the request are clipped, so a huge description or log line cannot fill the budget. */
export const DESCRIPTION_MAX_CHARS = 6000
export const CRITERION_MAX_CHARS = 400
export const CRITERIA_MAX = 30
