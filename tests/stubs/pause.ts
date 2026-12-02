import { createRatePause, type PauseStore } from "@/lib/github/rate-pause"

/** The pause in memory, with the rules of `github_rate_pause_set` (forward only, 60 s without a wait, one hour at most). `clock` is the test's clock in ms. */
export function memoryPause(clock: { now: number }) {
  const state = { until: 0, extended: [] as (number | null)[], failRead: false, failWrite: false }
  const store: PauseStore = {
    pausedUntil: async () => {
      if (state.failRead) throw new Error("db down")
      return state.until > clock.now ? new Date(state.until) : null
    },
    extend: async (seconds) => {
      if (state.failWrite) throw new Error("db down")
      state.extended.push(seconds)
      const wait = Math.min(seconds === null || seconds < 1 ? 60 : seconds, 3600)
      state.until = Math.max(state.until, clock.now + wait * 1000)
      return new Date(state.until)
    },
  }
  return { state, store, pause: createRatePause(store, () => new Date(clock.now), 0) }
}
