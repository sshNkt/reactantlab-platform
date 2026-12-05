import type { DeleteDeps, DeleteResult } from "./delete-account"
import { deleteAccount, DELETION_LEASE_SECONDS } from "./delete-account"
import { codeText } from "@/lib/tickets/errors"

/** Cron share of the time: its own budget and its own number of users (RL-16). */
export const DELETION_SWEEP_BUDGET_MS = 30_000
export const DELETION_SWEEP_LIMIT = 5
/** An unarchive (unarchive -> remove -> archive) is not started when less than this is left of the budget. */
export const UNARCHIVE_MIN_LEFT_MS = 10_000
/** Rows of github_events blanked per sweep. */
export const REDACT_BATCH = 500
/** RL-41: payload and repository name of a github_events row are blanked after this many days (the row stays for dedupe). */
export const PAYLOAD_RETENTION_DAYS = 30

export type DeletionSweepStore = {
  listPending(limit: number, leaseSeconds: number, opts: { onlyWithoutRepos: boolean }): Promise<string[]>
  redactOrphans(limit: number): Promise<number>
  redactExpired(olderThanDays: number, limit: number): Promise<number>
}

export type DeletionSweepDeps = {
  store: DeletionSweepStore
  /** Builds the delete deps for one user: `canUnarchive` (10 s left) and `hasTime` (budget not gone, checked before every repository). */
  deleteDeps: (canUnarchive: () => boolean, hasTime: () => boolean) => DeleteDeps
  isPaused: () => Promise<boolean>
  now?: () => number
  budgetMs?: number
  limit?: number
}

export type DeletionSweepCounts = { checked: number; deleted: number; pending: number; failed: number; redacted: number; expired: number }

/**
 * RL-16: first thing of the cron. Finishes deletions that were confirmed (mark older than 10 minutes, lease free) in order of
 * `deletion_claimed_at`, at most DELETION_SWEEP_LIMIT users and DELETION_SWEEP_BUDGET_MS. One user failing does not stop the others.
 * While GitHub is paused only users without repositories are taken (their deletion needs no GitHub). Then the payloads of deliveries of
 * repositories without a live run are blanked (closes the window between the webhook lookup and the deletion), and (RL-41) the payload and
 * repository name of every delivery older than PAYLOAD_RETENTION_DAYS are blanked (the row stays for dedupe).
 */
export async function sweepDeletions(deps: DeletionSweepDeps): Promise<DeletionSweepCounts> {
  const now = deps.now ?? Date.now
  const startedAt = now()
  const budget = deps.budgetMs ?? DELETION_SWEEP_BUDGET_MS
  const counts: DeletionSweepCounts = { checked: 0, deleted: 0, pending: 0, failed: 0, redacted: 0, expired: 0 }
  const canUnarchive = () => budget - (now() - startedAt) >= UNARCHIVE_MIN_LEFT_MS
  const hasTime = () => now() - startedAt < budget
  try {
    const paused = await deps.isPaused()
    const ids = await deps.store.listPending(deps.limit ?? DELETION_SWEEP_LIMIT, DELETION_LEASE_SECONDS, { onlyWithoutRepos: paused })
    for (const id of ids) {
      if (now() - startedAt >= budget) break
      counts.checked += 1
      let result: DeleteResult
      try {
        result = await deleteAccount(id, {}, deps.deleteDeps(canUnarchive, hasTime))
      } catch (error) {
        console.error(`[account] cron deletion failed ${codeText(error)}`)
        counts.failed += 1
        continue
      }
      if (result.status === "deleted") counts.deleted += 1
      else if (result.status === "failed") counts.failed += 1
      else counts.pending += 1
    }
  } catch (error) {
    console.error(`[account] cron deletions failed ${codeText(error)}`)
  }
  try {
    counts.redacted = await deps.store.redactOrphans(REDACT_BATCH)
  } catch (error) {
    console.error(`[account] cron redact failed ${codeText(error)}`)
  }
  try {
    counts.expired = await deps.store.redactExpired(PAYLOAD_RETENTION_DAYS, REDACT_BATCH)
  } catch (error) {
    console.error(`[account] cron redact expired failed ${codeText(error)}`)
  }
  console.info(`[account] cron deletions checked=${counts.checked} deleted=${counts.deleted} pending=${counts.pending} failed=${counts.failed} redacted=${counts.redacted} expired=${counts.expired}`)
  return counts
}
