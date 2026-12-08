import { toRateLimit } from "@/lib/tickets/errors"
import { logFailure } from "./log"
import { buildRevokedMessage } from "./message"
import type { IncidentDeps, IncidentOwner } from "./types"

/**
 * done = THIS call took access away; already = access was taken away earlier (the marks are completed, nothing is sent to GitHub);
 * unavailable = no revoker in this environment; deferred = GitHub is paused (or limited); failed = refused or an error (logged).
 */
export type RevokeResult = "done" | "already" | "deferred" | "failed" | "unavailable"

/**
 * Takes access away from the repository of a student's own run, once per repository (`isRevoked` first), and marks every sprint run of it.
 * It never throws and does not depend on the message limits or on `suppressed_at`. During the pause after the GitHub rate limit nothing is
 * asked of GitHub: the answer is `deferred` and the cron does it later (`sweepRevokes`). `revokeAndArchive` is idempotent, so a crash between
 * the GitHub calls and the mark is repaired by the next try.
 */
export async function tryRevoke(deps: IncidentDeps, repoId: number, owner: IncidentOwner, canUnarchive?: () => boolean): Promise<RevokeResult> {
  if (!deps.access) return "unavailable"
  try {
    if (await deps.store.isRevoked(repoId)) {
      // The repository is revoked already, but this incident (a second run, or a mark that stopped halfway) may not carry the mark yet: `markRevoked` is idempotent.
      await deps.store.markRevoked(repoId)
      return "already"
    }
    if (await deps.pause?.isPaused()) {
      console.info("[incidents] revoke deferred: GitHub paused after the rate limit")
      return "deferred"
    }
    if (owner.repo === null) {
      console.warn("[incidents] revoke impossible: the run has no repository name")
      return "failed"
    }
    const outcome = await deps.access.revoke({ repo: owner.repo, repoId }, owner.github_id, canUnarchive)
    if (outcome.status !== "done") {
      console.warn(`[incidents] revoke refused: code=${outcome.code}`)
      return "failed"
    }
    await deps.store.markRevoked(repoId)
    console.info("[incidents] access revoked and repository archived")
    return "done"
  } catch (error) {
    const limit = toRateLimit(error)
    if (limit) {
      await deps.pause?.remember(limit)
      console.warn("[incidents] revoke deferred: GitHub rate limit")
      return "deferred"
    }
    logFailure("revoke failed", error)
    return "failed"
  }
}

/** Cron step (RL-17, PR 2), placed before the incident messages and the reconcile: its own hard budget and limit, its own selection (not the message queue). */
export const REVOKE_SWEEP_BUDGET_MS = 20_000
/** A revoke is not started if less than this is left of the budget (a repository takes a handful of GitHub calls, a few seconds). */
export const REVOKE_CALL_ESTIMATE_MS = 6_000
export const REVOKE_SWEEP_LIMIT = 3
/** The oldest incidents looked at; the repositories among them are served oldest first. */
export const REVOKE_SWEEP_WINDOW = 50

export type RevokeSweepCounts = { checked: number; revoked: number; failed: number }

/** Never throws. In the pause nothing is done. */
export async function sweepRevokes(deps: IncidentDeps): Promise<RevokeSweepCounts> {
  const counts: RevokeSweepCounts = { checked: 0, revoked: 0, failed: 0 }
  if (!deps.access) return counts
  const now = deps.now ?? Date.now
  const startedAt = now()
  try {
    if (await deps.pause?.isPaused()) {
      console.info("[incidents] revoke sweep skipped: GitHub paused after the rate limit")
      return counts
    }
    const pending = await deps.store.listPendingRevokes(REVOKE_SWEEP_WINDOW)
    const first = new Map<number, string>()
    for (const p of pending) if (!first.has(p.repo_id)) first.set(p.repo_id, p.id)
    for (const [repoId, incidentId] of [...first].slice(0, REVOKE_SWEEP_LIMIT)) {
      if (now() - startedAt + REVOKE_CALL_ESTIMATE_MS > REVOKE_SWEEP_BUDGET_MS) break
      counts.checked += 1
      const owner = await deps.store.findOwner(repoId)
      if (owner === null) continue
      const result = await tryRevoke(deps, repoId, owner, () => now() - startedAt < REVOKE_SWEEP_BUDGET_MS)
      if (result === "done") {
        counts.revoked += 1
        await followUp(deps, incidentId)
      } else if (result === "deferred") break
      else if (result !== "already") counts.failed += 1
    }
  } catch (error) {
    logFailure("revoke sweep failed", error)
  }
  console.info(`[incidents] revoke sweep checked=${counts.checked} revoked=${counts.revoked} failed=${counts.failed}`)
  return counts
}

/** The owner was told "not revoked yet": a short second message says it is done. An incident that was never told about says it itself (its message reads the mark). */
async function followUp(deps: IncidentDeps, incidentId: string): Promise<void> {
  try {
    if (!deps.notifier.configured()) return
    const context = await deps.store.getNotifyContext(incidentId)
    if (context === null || !context.notified) return
    await deps.notifier.send(buildRevokedMessage(context))
  } catch (error) {
    logFailure("revoke follow-up failed", error)
  }
}
