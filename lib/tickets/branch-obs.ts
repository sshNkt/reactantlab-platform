import type { BranchObservation } from "./types"

/** The recorded head of every branch that is not a tombstone: `{ "<branch>": "<sha>" }` (what `TicketRun.branch_heads` holds). */
export function headsOf(obs: Record<string, BranchObservation>): Record<string, string> {
  const heads: Record<string, string> = {}
  for (const [branch, o] of Object.entries(obs)) if (o.sha !== null) heads[branch] = o.sha
  return heads
}

/**
 * Same rule as `ticket_record_branch_head` (20261205120000_rl25_branch_obs.sql): an observation is stale when a record of the branch
 * exists and is not older than it (EQUAL time is stale: two observations of one instant cannot be ordered).
 */
export function isStaleObservation(recorded: BranchObservation | undefined, observedAt: Date): boolean {
  if (!recorded) return false
  const at = Date.parse(recorded.at)
  return Number.isFinite(at) && observedAt.getTime() <= at
}

/** Reads the jsonb column defensively: anything that is not `{sha: string|null, at: string}` is dropped. */
export function parseBranchObs(value: unknown): Record<string, BranchObservation> {
  const out: Record<string, BranchObservation> = {}
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out
  for (const [branch, raw] of Object.entries(value)) {
    const o = raw as { sha?: unknown; at?: unknown } | null
    if (o && (typeof o.sha === "string" || o.sha === null) && typeof o.at === "string") out[branch] = { sha: o.sha, at: o.at }
  }
  return out
}
