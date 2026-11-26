/** Lease of one worker claim (claim_review): a live claim blocks other workers; it is above the AI timeout (60 s + 2 s) and the GitHub calls. */
export const LEASE_SECONDS = 180
/**
 * `reviews.attempts` counts claims since the last grade update, and claim_review has already counted the current one. The AI is
 * called only while attempts <= MAX_ATTEMPTS: after three claims that did not finish (the worker died or GitHub failed each time),
 * the fourth claim and later ones do not call the AI (ai_outcome "error") and only finish the approve by the tests.
 */
export const MAX_ATTEMPTS = 3
/** The diff of the PR is downloaded up to this size (bytes of the response); above it GitHub's diff is not read at all (ai_outcome "too_large"). */
export const MAX_DIFF_DOWNLOAD_BYTES = 200_000
/** What is sent to the AI: the diff without lock files above this size (bytes) is not sent (ai_outcome "too_large", the learner is approved by the tests). */
export const MAX_REVIEW_DIFF_BYTES = 60_000
/** Pages of 100 reviews read when looking for the bot's own approve. */
export const REVIEW_LIST_PAGES = 3
/** Pending reviews the cron run works through after the sweep. */
export const DRAIN_LIMIT = 1
/**
 * RL-09 step 3 ships the records, the worker and the schedule, but the pipeline is switched off in production: the prompt is ready (step 4)
 * but no approve is posted to GitHub (step 5). While false, `runReview` and the drain return at once; pending rows wait.
 * Step 5 turns it on.
 */
export const REVIEW_PIPELINE_LIVE = false
