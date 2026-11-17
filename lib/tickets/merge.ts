import { isoNow, type TicketDeps } from "./deps"
import { prUrl, type Loop } from "./loop"
import type { TicketRun } from "./types"

/**
 * Closes the ticket and settles the sprint. Every step is idempotent and re-checked from the stored state, so a
 * repeated event (redelivery, reconcile, two handlers at once) changes nothing the second time and a crash between
 * steps is repaired by the next call:
 *   markDone (status <> done) -> activity "merged" (dedupe) -> next ticket locked -> open
 *   -> current_day raised to 1 + done tickets (never lowered, never above the number of tickets)
 *   -> all done: completed_at where null + activity "sprint_done" (dedupe).
 */
export async function completeMerge(deps: TicketDeps, loop: Loop, ticket: TicketRun, mergedAt: string | null): Promise<void> {
  const { store } = deps
  const at = mergedAt ?? isoNow(deps)
  await store.markDone(ticket.id, at)
  await store.addActivity({
    user_id: loop.run.user_id,
    sprint_run_id: loop.run.id,
    ticket_run_id: ticket.id,
    kind: "merged",
    params: { ticket: ticket.code },
    url: ticket.pr_number ? prUrl(loop, ticket.pr_number) : null,
    dedupe_key: `merged:${ticket.code}`,
  })
  await settleSprint(deps, loop)
}

export async function settleSprint(deps: TicketDeps, loop: Loop): Promise<void> {
  const { store } = deps
  const tickets = await store.listTicketRuns(loop.run.id)
  if (tickets.length === 0) return
  const done = tickets.filter((t) => t.status === "done")

  const next = tickets.find((t) => t.status === "locked")
  if (next && tickets.filter((t) => t.position < next.position).every((t) => t.status === "done")) {
    await store.openTicket(next.id, isoNow(deps))
  }
  await store.raiseDay(loop.run.id, Math.min(1 + done.length, tickets.length))

  if (done.length === tickets.length) {
    await store.completeSprint(loop.run.id, isoNow(deps))
    await store.addActivity({
      user_id: loop.run.user_id,
      sprint_run_id: loop.run.id,
      ticket_run_id: null,
      kind: "sprint_done",
      params: { sprint: loop.run.sprint_position },
      url: null,
      dedupe_key: `sprint_done:${loop.run.id}`,
    })
  }
}
