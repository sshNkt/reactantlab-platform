import { logError } from "@/lib/tickets/errors"
import { DRAIN_LIMIT } from "./config"
import { runReview } from "./worker"
import type { ReviewDeps } from "./types"

/** Cron: works through pending reviews whose lease is expired or empty (a lost schedule, a dead worker). Never throws. Returns how many were tried. */
export async function drainPendingReviews(deps: ReviewDeps, limit: number = DRAIN_LIMIT): Promise<number> {
  if (!deps.live) return 0
  try {
    const ids = await deps.store.listPendingIds(limit)
    for (const id of ids) await runReview(id, deps)
    return ids.length
  } catch (error) {
    logError("review drain failed", error, "reviews")
    return 0
  }
}
