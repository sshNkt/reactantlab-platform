/** Lease of one worker claim (claim_review): a live claim blocks other workers; it is above the AI timeout (60 s + 2 s) and the GitHub calls. */
export const LEASE_SECONDS = 180
/**
 * `reviews.attempts` counts claims since the last grade update, and claim_review has already counted the current one. The AI is
 * called only while attempts <= MAX_ATTEMPTS: after three claims that did not finish (the worker died or GitHub failed each time),
 * the fourth claim and later ones do not call the AI (ai_outcome "error") and only finish the approve by the tests.
 */
export const MAX_ATTEMPTS = 3
/** Diff above this size (bytes of the response) is not sent to the AI (ai_outcome "too_large"). About a third of the Sonnet input cap in characters. */
export const MAX_DIFF_BYTES = 200_000
/** Pages of 100 reviews read when looking for the bot's own approve. */
export const REVIEW_LIST_PAGES = 3
/** Pending reviews the cron run works through after the sweep. */
export const DRAIN_LIMIT = 1
/**
 * RL-09 step 3 ships the records, the worker and the schedule, but the pipeline is switched off in production: there is no real prompt
 * yet (step 4) and no approve is posted to GitHub (step 5). While false, `runReview` and the drain return at once; pending rows wait.
 * Step 5 turns it on.
 */
export const REVIEW_PIPELINE_LIVE = false
