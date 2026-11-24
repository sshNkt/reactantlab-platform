import type { EventStore } from "@/lib/github/events"

export type ClaimRow = { processed: boolean; claimedAt: number | null; token: string | null }

/**
 * In-memory model of github_events + claim_github_event. Each method body is synchronous (no await),
 * so it is atomic like one SQL statement. `clock.now` is the "database" time in ms.
 */
export function claimRows() {
  const rows = new Map<string, ClaimRow>()
  const clock = { now: 1_000_000_000 }
  let seq = 0
  const methods: Pick<EventStore, "claimEvent" | "releaseClaim" | "markProcessed"> = {
    claimEvent: async (e, leaseSeconds) => {
      const row = rows.get(e.delivery_id)
      const token = `t${++seq}`
      if (!row) {
        rows.set(e.delivery_id, { processed: false, claimedAt: clock.now, token })
        return { status: "claimed", token }
      }
      if (row.processed) return { status: "processed" }
      if (row.claimedAt === null || row.claimedAt < clock.now - leaseSeconds * 1000) {
        row.claimedAt = clock.now
        row.token = token
        return { status: "claimed", token }
      }
      return { status: "in_progress" }
    },
    releaseClaim: async (id, token) => {
      const row = rows.get(id)
      if (row && !row.processed && row.token === token) {
        row.claimedAt = null
        row.token = null
      }
    },
    markProcessed: async (id, token) => {
      const row = rows.get(id)
      if (!row || row.token !== token) return false
      row.processed = true
      return true
    },
  }
  return { rows, clock, methods }
}
