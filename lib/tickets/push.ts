import { isoNow, type TicketDeps } from "./deps"
import type { Loop } from "./loop"
import type { TicketRun } from "./types"

/**
 * Steps Branch and Push for a branch `<prefix>-NNN-…` of an unlocked ticket: the same writes for the `push` webhook and for the
 * reconcile that finds the branch at GitHub. Branch (branch_pushed_at) is set by the first push of any branch of the ticket; `branch` follows the last push with commits;
 * the feed line "You pushed <branch>" is written once per branch (dedupe `branch_pushed:<code>:<branch>`);
 * `hasCommits` sets Push to server time; open -> in_progress. Server time, not the commit timestamp: that one is set by the user's machine.
 */
export async function recordBranchPush(deps: TicketDeps, loop: Loop, ticket: TicketRun, branch: string, hasCommits: boolean): Promise<void> {
  const { store } = deps
  const at = isoNow(deps)
  const first = await store.recordBranch(ticket.id, branch, at)
  // `branch` is the last branch of the ticket that a push with commits came to; Branch (branch_pushed_at) stays the first push.
  if (!first && hasCommits && ticket.branch !== branch) await store.setBranch(ticket.id, branch)
  await store.addActivity({
    user_id: loop.run.user_id,
    sprint_run_id: loop.run.id,
    ticket_run_id: ticket.id,
    kind: "branch_pushed",
    params: { ticket: ticket.code, branch },
    url: null,
    // once per branch: a second branch of the same ticket gets its own line
    dedupe_key: `branch_pushed:${ticket.code}:${branch}`,
  })
  await store.markInProgress(ticket.id)
  if (hasCommits) await store.recordPush(ticket.id, at)
}
