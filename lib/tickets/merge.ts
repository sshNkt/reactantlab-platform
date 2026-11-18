import { isoNow, type TicketDeps } from "./deps"
import { prUrl, type Loop } from "./loop"
import type { TicketRun } from "./types"

export type MergedPull = { number: number; headSha: string; mergedAt: string | null }

/**
 * A PR of the ticket was merged. The ticket is closed (completeMerge) only if the last counted report is a pass for exactly
 * the head of the merged PR (no block). Otherwise the ticket stays in progress, the PR is unlinked (a new PR can be linked),
 * and the merge is remembered in the ticket run (merged_pr_number, merged_head_sha) that a later passing run of that head can
 * turn into "done" (processMergedGradeRun); a `merged_unpassed` feed row (pr, ticket, head_sha, once per PR) is the history line. The day does not grow and the next ticket stays locked.
 * The ticket is read again here: a report counted a moment ago must not be missed.
 */
export async function handleMergedPull(deps: TicketDeps, loop: Loop, linked: TicketRun, pr: MergedPull): Promise<"done" | "unpassed"> {
  const { store } = deps
  const ticket = (await store.listTicketRuns(loop.run.id)).find((t) => t.id === linked.id) ?? linked
  const report = ticket.tests_result
  const passed =
    ticket.pr_number === pr.number && report !== null && report.head_sha === pr.headSha && report.status === "passed" && !report.block_reason
  if (ticket.status === "done" || passed) {
    await completeMerge(deps, loop, ticket, pr.mergedAt)
    return "done"
  }
  await store.addActivity({
    user_id: loop.run.user_id,
    sprint_run_id: loop.run.id,
    ticket_run_id: ticket.id,
    kind: "merged_unpassed",
    params: { pr: pr.number, ticket: ticket.code, head_sha: pr.headSha },
    url: prUrl(loop, pr.number),
    dedupe_key: `merged_unpassed:${pr.number}`,
  })
  // False when a newer merged PR is remembered already: this older one is only unlinked.
  if (!(await store.markMergedUnpassed(ticket.id, pr.number, pr.headSha))) await store.unlinkPr(ticket.id, pr.number)
  return "unpassed"
}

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
