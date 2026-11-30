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
