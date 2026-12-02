import { GithubPausedError, GithubRateLimitError, SECONDARY_LIMIT_MIN_WAIT_SECONDS, toRateLimit } from "@/lib/tickets/errors"

/**
 * RL-25: the pause after the GitHub rate limit. While it runs nothing asks GitHub (screens, cron, webhooks, actions); the stored
 * state is shown and the reconcile catches up after the pause. https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
 * The pause is kept in the database (`github_rate_pause`, see 20261205130000_rl25_rate_pause.sql): all instances see it, and the
 * database computes the end (forward only, at most one hour from now).
 */
export type PauseStore = {
  /** The end of the pause if it is in the future, else null. */
  pausedUntil(): Promise<Date | null>
  /** Extends the pause by `seconds` from now (null = the minimum); never shortens it. Returns the new end. */
  extend(seconds: number | null): Promise<Date | null>
}

export type RatePause = {
  /** True while the pause runs. A failed read is logged (no text) and counts as "not paused": the loop goes on. Never throws. */
  isPaused(): Promise<boolean>
  /** Seconds left (rounded up), null when not paused. Never throws. */
  remainingSeconds(): Promise<number | null>
  /** Saves a limit that was caught. A pause that is only being obeyed (GithubPausedError) is not saved again. Never throws. */
  remember(error: unknown): Promise<void>
}

/** How long an instance trusts what it read of the pause (ms), "not paused" included: one read per window instead of one per GitHub request. */
export const PAUSE_CACHE_MS = 3000

/**
 * The pause on top of a store (the database one in production, a stub in tests). `now` rounds the remaining seconds and times the cache.
 * The answer of the store (also "not paused") is kept for `cacheMs` (PAUSE_CACHE_MS) on this instance; a saved limit updates it at once.
 * A pause saved by ANOTHER instance is seen after at most `cacheMs`. A failed read is not cached.
 */
export function createRatePause(store: PauseStore, now: () => Date = () => new Date(), cacheMs: number = PAUSE_CACHE_MS): RatePause {
  let cached: { end: Date | null; readAt: number } | null = null
  const until = async (): Promise<Date | null> => {
    const at = now().getTime()
    if (cacheMs > 0 && cached !== null && at - cached.readAt >= 0 && at - cached.readAt < cacheMs) return cached.end
    try {
      const end = await store.pausedUntil()
      cached = { end, readAt: at }
      return end
    } catch {
      console.error("[github-pause] read failed")
      return null
    }
  }
  return {
    isPaused: async () => (await until()) !== null,
    remainingSeconds: async () => {
      const end = await until()
      return end === null ? null : Math.max(1, Math.ceil((end.getTime() - now().getTime()) / 1000))
    },
    remember: async (error) => {
      if (!(error instanceof GithubRateLimitError) || error instanceof GithubPausedError) return
      try {
        const end = await store.extend(error.retryAfterSeconds)
        cached = { end, readAt: now().getTime() }
        console.warn(`[github-pause] saved retry_after=${error.retryAfterSeconds ?? SECONDARY_LIMIT_MIN_WAIT_SECONDS}`)
      } catch {
        console.error("[github-pause] save failed")
      }
    },
  }
}

/**
 * The one place that stops GitHub requests: `octokit.hook.wrap("request", pauseHook(pause))`. Before a request the pause is read; while
 * it runs the request is not sent (GithubPausedError). A rate limit that comes back from GitHub is saved, whoever asked, and rethrown unchanged.
 */
export function pauseHook(pause: RatePause): <T>(request: (options: Record<string, unknown>) => Promise<T>, options: Record<string, unknown>) => Promise<T> {
  return async (request, options) => {
    const left = await pause.remainingSeconds()
    if (left !== null) throw new GithubPausedError(left)
    try {
      return await request(options)
    } catch (error) {
      const limit = toRateLimit(error)
      if (limit) await pause.remember(limit)
      throw error
    }
  }
}
