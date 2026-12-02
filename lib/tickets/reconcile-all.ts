import { nowOf, type TicketDeps } from "./deps"
import { GithubRateLimitError, logError } from "./errors"
import { reconcile } from "./reconcile"

/** Sprint runs looked at by one sweep, at most. */
export const SWEEP_LIMIT = 50
/** Time budget of one sweep: below the 60 s limit of the route (maxDuration), the rest is for the answer. */
export const SWEEP_BUDGET_MS = 45_000

/** The sweep is skipped when the remaining share of the GitHub REST core limit is below this (the users' own screens need it too). */
export const MIN_RATE_LIMIT_SHARE = 0.2

export type SweepCounts = { checked: number; reconciled: number; skipped: number; failed: number }

/**
 * Periodic safety net: the active sprint runs in a fair queue (never reconciled first, then the least recently reconciled),
 * each through the same `reconcile` as the screens (with its 60 s throttle, claimReconcile). A run that fails is logged in one line
 * (no secrets, no user data) and the others go on. The budget is checked between runs; the rest waits for the next sweep, and
 * since reconciled runs move to the end of the queue, nobody starves. Only counters are returned.
 */
export async function reconcileAll(deps: TicketDeps, options: { limit?: number; budgetMs?: number } = {}): Promise<SweepCounts> {
  const budgetMs = options.budgetMs ?? SWEEP_BUDGET_MS
  const startedAt = nowOf(deps).getTime()
  const counts: SweepCounts = { checked: 0, reconciled: 0, skipped: 0, failed: 0 }
  // RL-25: the pause after the GitHub rate limit (the cron route checks it before the client is made; this is the same check for other callers).
  if (await deps.pause?.isPaused()) {
    console.info("[tickets] sweep skipped: GitHub paused after the rate limit")
    return counts
  }
  // One cheap call first (GET /rate_limit is not counted). If it cannot be read, the sweep goes on: the per-step errors are handled anyway.
  // A rate limit on this very call stops the sweep and is saved as a pause (the wait comes from GitHub: retry-after / x-ratelimit-reset).
  let limit: Awaited<ReturnType<typeof deps.gh.rateLimit>> = null
  try {
    limit = await deps.gh.rateLimit()
  } catch (error) {
    if (error instanceof GithubRateLimitError) {
      await deps.pause?.remember(error)
      logError("sweep: rate limit on the first check", error)
      return counts
    }
  }
  // Only a low remainder (not yet a limit): the sweep is skipped, NO pause is saved (the limit has not been hit, the next sweep may go on).
  if (limit && limit.remaining < limit.limit * MIN_RATE_LIMIT_SHARE) {
    console.warn(`[tickets] sweep skipped: GitHub rate limit low (${limit.remaining}/${limit.limit})`)
    return counts
  }
  const runs = await deps.store.listActiveSprintRuns(options.limit ?? SWEEP_LIMIT)
  for (const run of runs) {
    if (nowOf(deps).getTime() - startedAt >= budgetMs) break
    counts.checked += 1
    try {
      const result = await reconcile(deps, run.user_id, { sweep: true, runId: run.id })
      if (result.failed) counts.failed += 1
      else if (result.ran) counts.reconciled += 1
      else counts.skipped += 1
    } catch (error) {
      counts.failed += 1
      logError("sweep: a run failed", error)
      // GitHub refuses everything until the limit resets: the other runs are not touched (they stay first in the queue).
      // The pause is saved by `reconcile` (it catches the limit first); a pause that is only obeyed is not extended.
      if (error instanceof GithubRateLimitError) break
    }
  }
  return counts
}
