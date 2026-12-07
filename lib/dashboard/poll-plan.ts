/** RL-31: when the ticket page asks for the status. Pure, no timers. */

/** Pause between two checks, counted from the end of the previous one. */
export const POLL_INTERVAL_MS = 7_000
/** Continuous waiting after which polling stops (a return to the tab starts it again). */
export const POLL_MAX_MS = 15 * 60 * 1000

/** Focus and visibilitychange often fire together: at most one return-to-tab check per this time. */
export const CHECK_DEBOUNCE_MS = 1_000

/** Return-to-tab check (focus or visible): not while a request is in flight, not within CHECK_DEBOUNCE_MS of the previous check. */
export function shouldCheckNow(input: { inFlight: boolean; lastCheckAt: number | null; now: number }): boolean {
  if (input.inFlight) return false
  return input.lastCheckAt === null || input.now - input.lastCheckAt >= CHECK_DEBOUNCE_MS
}

export type PollDecision = "poll" | "pause" | "stop"

/**
 * stop: nothing is awaited any more, or the 15 minutes are used up. pause: the tab is in the background (resumes by itself
 * when it becomes visible). poll: ask now (after the interval).
 */
export function pollDecision(input: { visible: boolean; waiting: boolean; elapsedMs: number }): PollDecision {
  if (!input.waiting) return "stop"
  if (input.elapsedMs >= POLL_MAX_MS) return "stop"
  return input.visible ? "poll" : "pause"
}

/**
 * Backstop for a lost webhook: while a result is awaited, the client asks the server to reconcile with GitHub this often
 * (the first call after the same time; a grade takes about a minute and a half).
 */
export const RECONCILE_EVERY_MS = 90_000

/**
 * Whether to call the reconcile now. Only while polling would run (visible tab, still waiting, within POLL_MAX_MS) and
 * only when RECONCILE_EVERY_MS has passed since the previous call (or since the loop started, when there was none).
 */
export function reconcileDue(input: { visible: boolean; waiting: boolean; elapsedMs: number; sinceLastMs: number }): boolean {
  if (pollDecision(input) !== "poll") return false
  return input.sinceLastMs >= RECONCILE_EVERY_MS
}

/**
 * The moment the reconcile interval counts from: the start of the wait, then the start of each reconcile call. Kept across loop
 * restarts (return to the tab) so frequent returns cannot postpone the call; cleared when nothing is awaited.
 */
export function nextReconcileAnchor(anchor: number | null, now: number, waiting: boolean): number | null {
  if (!waiting) return null
  return anchor ?? now
}

/**
 * RL-55: what the page waits for. result = the grade or Ana's review (polling plus the reconcile with GitHub); merge = a green, reviewed
 * (or not) PR that the student can merge (polling only: a lost webhook is healed by the cron, GitHub API calls must not grow);
 * none = nothing. A result wins over a merge.
 */
export type PollMode = "result" | "merge" | "none"

export function pollModeOf(input: { waiting: boolean; awaitingMerge: boolean }): PollMode {
  if (input.waiting) return "result"
  return input.awaitingMerge ? "merge" : "none"
}

/** Reconcile with GitHub only in the "result" mode; the other conditions are those of `reconcileDue`. */
export function reconcileDueIn(mode: PollMode, input: { visible: boolean; elapsedMs: number; sinceLastMs: number }): boolean {
  return reconcileDue({ ...input, waiting: mode === "result" })
}

/** The page is refreshed when the fingerprint of an answer differs from the last one seen. */
export function shouldRefresh(lastFingerprint: string, fingerprint: string): boolean {
  return lastFingerprint !== fingerprint
}
