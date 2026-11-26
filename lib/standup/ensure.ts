import type { NewActivity } from "@/lib/tickets/types"
import type { StandupLine } from "@/lib/dashboard/types"
import { linesFromSkeleton } from "./lines"

/** A ticket in work that has no standup yet, or has one without its feed line. */
export type PendingStandup = {
  ticketRunId: string
  userId: string
  sprintRunId: string
  code: string
  /** `tickets.standup_skeleton`. */
  skeleton: unknown
  /** GitHub login of the user (`{name}`). */
  login: string
  /** The standup row exists but its feed line is missing (an earlier write of the line failed): only the line is repaired. */
  hasStandup: boolean
}

export interface StandupWriter {
  /** Ticket runs of the sprint run that are open / in progress / in review and have no standup row or no feed line for it. */
  listPending(sprintRunId: string): Promise<PendingStandup[]>
  /** `insert ... on conflict (ticket_run_id) do nothing`. True = a row was added. */
  insert(row: { userId: string; ticketRunId: string; lines: StandupLine[] }): Promise<boolean>
  /** Insert ignoring a repeated dedupe_key. */
  addActivity(activity: NewActivity): Promise<boolean>
}

/**
 * The standup snapshot of every ticket that is available now. Idempotent: a second call (webhook, reconcile, screen) adds nothing,
 * and the feed line "Ana posted today's standup" is written once (dedupe key); a standup whose line is missing gets the line on the next call. A ticket whose skeleton has no
 * replies gets no standup. Returns the number of standups added.
 */
export async function ensureStandups(store: StandupWriter, sprintRunId: string): Promise<number> {
  let added = 0
  for (const p of await store.listPending(sprintRunId)) {
    if (!p.hasStandup) {
      const lines = linesFromSkeleton(p.skeleton, { name: p.login, ticket: p.code })
      if (lines.length === 0) continue
      // False: another call added it; it (or the next call) writes the line, and the dedupe key keeps it single.
      if (await store.insert({ userId: p.userId, ticketRunId: p.ticketRunId, lines })) added += 1
    }
    await store.addActivity({
      user_id: p.userId,
      sprint_run_id: p.sprintRunId,
      ticket_run_id: p.ticketRunId,
      kind: "standup_posted",
      params: { ticketCode: p.code },
      url: null,
      dedupe_key: `standup_posted:${p.ticketRunId}`,
    })
  }
  return added
}
