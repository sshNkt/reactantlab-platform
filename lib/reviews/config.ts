/** Lease of one worker claim (claim_review): a live claim blocks other workers; it is above the AI timeout (60 s + 2 s) and the GitHub calls. */
export const LEASE_SECONDS = 180
/**
 * `reviews.attempts` counts claims since the last grade update, and claim_review has already counted the current one. The AI is
 * called only while attempts <= MAX_ATTEMPTS: after three claims that did not finish (the worker died or GitHub failed each time),
 * the fourth claim and later ones do not call the AI (ai_outcome "error") and only finish the approve by the tests.
 * The rule Q4 in giveUpSafely (RL-38: a failed AI call plus a GitHub limit in the window is an ordinary failure, the attempt stays used) relies on
 * MAX_ATTEMPTS < MAX_CLAIMS: the AI is never called in the claims where giveUp starts, so a limit there never has a paid call to protect.
 * Pinned by a test (tests/reviews-rl38.test.ts).
 */
export const MAX_ATTEMPTS = 3
/**
 * Claims in all, whatever the reason (the AI limit above is only about the AI call; it must stay below MAX_CLAIMS, see MAX_ATTEMPTS). A claim that ends with a caught error leaves the row
 * pending with `lease_until` pushed by CLAIM_BACKOFF_MINUTES[attempts - 1]; after the MAX_CLAIMS-th failed claim the review is given up:
 * done, ai_outcome "error", no approve, a loud log line `[reviews] gave_up review=<id>`.
 */
export const MAX_CLAIMS = 6
/**
 * RL-38: the hard bound of claims for a review whose GitHub rate limit keeps coming after the refund window (RATE_LIMIT_REFUND_WINDOW_MS).
 * Past the window a limit inside giveUp can only wait out the pause, so the claims would grow without end; from this number of claims on, that
 * limit closes the row `gave_up` without a GitHub request for the close itself, only the write of the close (the claim before it has already made requests, and that is
 * where the limit is caught; a request in giveUp would hit the limit again). MAX_CLAIMS + 3 = three more pauses at most.
 */
export const MAX_CLAIMS_HARD = MAX_CLAIMS + 3
/** RL-25: the longest pause of one GitHub rate limit for a review lease, in seconds (as the stored pause: at most one hour). */
export const RATE_LIMIT_MAX_PAUSE_SECONDS = 3600
/**
 * RL-25: how long a review may wait out the GitHub rate limit without using up claims, counted from the creation of the row (`reviews.created_at`;
 * a new grade of the same commit does not reset it, so after a re-grade the window may be shorter or already over: the safe side, the ordinary rules).
 * Longer than this, the limit is an ordinary failure without exceptions: the attempt stays used, MAX_CLAIMS and giveUp apply, and a limit inside
 * giveUp closes the row `gave_up` after MAX_CLAIMS_HARD claims (no GitHub request), so a limit that never ends cannot keep a review pending forever.
 */
export const RATE_LIMIT_REFUND_WINDOW_MS = 6 * 60 * 60 * 1000
/** Pause before the next claim after a failed claim number n = 1..5 (index n - 1), in minutes. */
export const CLAIM_BACKOFF_MINUTES = [5, 10, 20, 40, 80] as const
/** The diff of the PR is downloaded up to this size (bytes of the response); above it GitHub's diff is not read at all (ai_outcome "too_large"). */
export const MAX_DIFF_DOWNLOAD_BYTES = 200_000
/** What is sent to the AI: the diff without lock files and Drizzle snapshots above this size (bytes) is not sent (ai_outcome "too_large", the learner is approved by the tests). */
export const MAX_REVIEW_DIFF_BYTES = 60_000
/** Pages of 100 reviews read when looking for the bot's own approve. */
export const REVIEW_LIST_PAGES = 3
/** Pending reviews the cron run works through after the sweep. */
export const DRAIN_LIMIT = 1
/**
 * The pipeline is on (RL-09 step 5): `runReview` and the drain work on pending rows, and the bot posts the approve after the tests.
 * Without ANTHROPIC_API_KEY the AI client is the stub: the approve is still posted (by the tests alone) and a loud error is logged once.
 * Switching it off (false) makes `runReview` and the drain return at once; pending rows wait.
 */
export const REVIEW_PIPELINE_LIVE = true
