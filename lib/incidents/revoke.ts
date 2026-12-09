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
  return (await revokeAttempt(deps, repoId, owner, canUnarchive)).result
}

/** `needsNote`: the rows that got `revoked_at` in THIS call, the incident of the caller itself NOT counted (`exceptId`), include one the owner was told about as "not revoked yet" (or one that is suppressed). */
/** `marked`: how many incidents got `revoked_at` in THIS call (the incident of the caller itself included when it is a student's own run). */
export type RevokeAttempt = { result: RevokeResult; needsNote: boolean; marked: number }

/** `tryRevoke` with what the caller needs to decide on the short "access revoked" message (see `sendRevokedNote`). Never throws. */
export async function revokeAttempt(deps: IncidentDeps, repoId: number, owner: IncidentOwner, canUnarchive?: () => boolean, exceptId: string | null = null): Promise<RevokeAttempt> {
  if (!deps.access) return { result: "unavailable", needsNote: false, marked: 0 }
  try {
    if (await deps.store.isRevoked(repoId)) {
      // The repository is revoked already, but this incident (a second run, or a mark that stopped halfway) may not carry the mark yet: `markRevoked` is idempotent.
      const marked = await deps.store.markRevoked(repoId, exceptId)
      return { result: "already", needsNote: marked.needsNote, marked: marked.rows }
    }
    if (await deps.pause?.isPaused()) {
      console.info("[incidents] revoke deferred: GitHub paused after the rate limit")
      return { result: "deferred", needsNote: false, marked: 0 }
    }
    if (owner.repo === null) {
      console.warn("[incidents] revoke impossible: code=no_repository_name")
      return { result: "failed", needsNote: false, marked: 0 }
    }
    const outcome = await deps.access.revoke({ repo: owner.repo, repoId }, owner.github_id, canUnarchive)
    if (outcome.status !== "done") {
      console.warn(`[incidents] revoke refused: code=${outcome.code}`)
      return { result: "failed", needsNote: false, marked: 0 }
    }
    const marked = await deps.store.markRevoked(repoId, exceptId)
    console.info("[incidents] access revoked and repository archived")
    return { result: "done", needsNote: marked.needsNote, marked: marked.rows }
  } catch (error) {
    const limit = toRateLimit(error)
    if (limit) {
      await deps.pause?.remember(limit)
      console.warn("[incidents] revoke deferred: GitHub rate limit")
      return { result: "deferred", needsNote: false, marked: 0 }
    }
    logFailure("revoke failed", error)
    return { result: "failed", needsNote: false, marked: 0 }
  }
}

/** Cron step (RL-17, PR 2), placed before the incident messages and the reconcile: its own hard budget and limit, its own selection (not the message queue). */
export const REVOKE_SWEEP_BUDGET_MS = 20_000
/** A revoke is not started if less than this is left of the budget (a repository takes a handful of GitHub calls, a few seconds). */
export const REVOKE_CALL_ESTIMATE_MS = 6_000
export const REVOKE_SWEEP_LIMIT = 3
/** The oldest incidents looked at; the repositories among them are served oldest first. */
export const REVOKE_SWEEP_WINDOW = 50
/**
 * The cron finishes only revokes of incidents younger than this (`created_at`). Older ones are left to the owner (docs/ops/org-protection.md):
 * a row that cannot be revoked (a refusal, no repository, no owner) must not hold the queue for ever, and rows written before this step existed
 * must not cause a revoke long after the fact.
 */
export const REVOKE_SWEEP_MAX_AGE_MS = 24 * 60 * 60 * 1000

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
    const pending = await deps.store.listPendingRevokes(REVOKE_SWEEP_WINDOW, startedAt - REVOKE_SWEEP_MAX_AGE_MS)
    const repos = new Set<number>()
    for (const p of pending) repos.add(p.repo_id)
    for (const repoId of [...repos].slice(0, REVOKE_SWEEP_LIMIT)) {
      if (now() - startedAt + REVOKE_CALL_ESTIMATE_MS > REVOKE_SWEEP_BUDGET_MS) break
      counts.checked += 1
      const owner = await deps.store.findOwner(repoId)
      if (owner === null) {
        counts.failed += 1
        console.warn("[incidents] revoke sweep: not revoked, code=no_owner")
        continue
      }
      const attempt = await revokeAttempt(deps, repoId, owner, () => now() - startedAt < REVOKE_SWEEP_BUDGET_MS)
      if (attempt.result === "done") counts.revoked += 1
      else if (attempt.result === "deferred") break
      else if (attempt.result !== "already") {
        counts.failed += 1
        console.warn(`[incidents] revoke sweep: not revoked, code=${attempt.result}`)
      }
      if (attempt.needsNote) await sendRevokedNote(deps, owner, repoId)
    }
  } catch (error) {
    logFailure("revoke sweep failed", error)
  }
  console.info(`[incidents] revoke sweep checked=${counts.checked} revoked=${counts.revoked} failed=${counts.failed}`)
  return counts
}

/**
 * The short second message "access revoked". At most one per revoke: the caller sends it when a revoke was really done and no incident message of
 * its own will carry it, or when `markRevoked` just completed rows the owner was told about as "not revoked yet" (`needsNote`); those rows get
 * `revoked_at` once, so later cron calls find nothing and send nothing. Never throws; not configured = nothing is sent.
 */
export async function sendRevokedNote(deps: IncidentDeps, owner: IncidentOwner, repoId: number): Promise<void> {
  try {
    if (!deps.notifier.configured() || owner.login === null) return
    await deps.notifier.send(buildRevokedMessage({ login: owner.login, repo: owner.repo, repo_id: repoId }))
  } catch (error) {
    logFailure("revoke note failed", error)
  }
}
