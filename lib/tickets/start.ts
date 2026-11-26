import { ensureStandupsSafe } from "./standups"
import { isoNow, type TicketDeps } from "./deps"

type StartDeps = Pick<TicketDeps, "store" | "now" | "standups">

/**
 * Creates the ticket runs of a sprint run: the first ticket by position is `open`, the rest `locked`.
 * Idempotent: existing rows are never touched, a repeated call adds nothing, and "Sprint N started" is
 * written once (dedupe key). It is called from the project start and again whenever a run without ticket
 * runs is met (webhook, reconcile, screens), so runs created before P6 catch up without a data migration.
 */
export async function ensureTicketRuns(deps: StartDeps, sprintRunId: string): Promise<void> {
  const { store } = deps
  const run = await store.getSprintRun(sprintRunId)
  if (!run) return
  const [tickets, existing] = await Promise.all([store.listSprintTickets(run.sprint_id), store.listTicketRuns(run.id)])
  const have = new Set(existing.map((t) => t.ticket_id))
  const missing = tickets.filter((t) => !have.has(t.id)).sort((a, b) => a.position - b.position)
  const at = isoNow(deps)
  if (missing.length > 0) {
    // The first ticket of the sprint opens at once; a ticket added later stays locked behind the earlier ones.
    const firstNew = existing.length === 0 ? missing[0].id : null
    await store.insertTicketRuns(
      missing.map((t) => ({
        user_id: run.user_id,
        sprint_run_id: run.id,
        ticket_id: t.id,
        status: t.id === firstNew ? "open" : "locked",
        started_at: t.id === firstNew ? at : null,
      })),
    )
  }
  if (tickets.length > 0) {
    await store.addActivity({
      user_id: run.user_id,
      sprint_run_id: run.id,
      ticket_run_id: null,
      kind: "sprint_started",
      params: { sprint: run.sprint_position },
      url: null,
      dedupe_key: `sprint_started:${run.id}`,
    })
  }
  // The first ticket just opened: its standup (idempotent; a no-op without a writer).
  await ensureStandupsSafe(deps, run.id)
}
