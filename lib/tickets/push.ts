import { isoNow, type TicketDeps } from "./deps"
import type { Loop } from "./loop"
import type { TicketRun } from "./types"

/**
 * Steps Branch and Push for a branch `slot-NNN-…` of an unlocked ticket: the same writes for the `push` webhook and for the
 * reconcile that finds the branch at GitHub. Branch is set once (first push) with its feed line (dedupe `branch_pushed:<code>`);
 * `hasCommits` sets Push to server time; open -> in_progress. Server time, not the commit timestamp: that one is set by the user's machine.
 */
export async function recordBranchPush(deps: TicketDeps, loop: Loop, ticket: TicketRun, branch: string, hasCommits: boolean): Promise<void> {
  const { store } = deps
  const at = isoNow(deps)
  if (await store.recordBranch(ticket.id, branch, at)) {
    await store.addActivity({
      user_id: loop.run.user_id,
      sprint_run_id: loop.run.id,
      ticket_run_id: ticket.id,
      kind: "branch_pushed",
      params: { ticket: ticket.code, branch },
      url: null,
      dedupe_key: `branch_pushed:${ticket.code}`,
    })
  }
  await store.markInProgress(ticket.id)
  if (hasCommits) await store.recordPush(ticket.id, at)
}
