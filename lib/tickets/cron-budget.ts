/** One pending review can take a Sonnet call of up to 62 s plus GitHub calls (RL-09); it is started only if this much of the route limit is left. */
export const REVIEW_DRAIN_MIN_LEFT_MS = 75_000

/**
 * RL-16: the account deletions (up to 30 s) and the sweep (up to 45 s) run before the review drain, so the drain may start too late for
 * the limit of the route (`maxDuration`). Time is measured from the start of the request; too little left = the drain is skipped and the
 * next sweep takes the reviews (they stay pending).
 */
export function hasTimeForReviewDrain(startedAtMs: number, nowMs: number, maxDurationSeconds: number): boolean {
  return maxDurationSeconds * 1000 - (nowMs - startedAtMs) >= REVIEW_DRAIN_MIN_LEFT_MS
}
