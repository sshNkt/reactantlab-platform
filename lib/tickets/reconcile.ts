import { errorText, nowOf, type TicketDeps } from "./deps"
import { processGradeRun } from "./grade"
import { isOwnPull, linkPullRequest } from "./link"
import { loadLoop, type Loop } from "./loop"
import { completeMerge } from "./merge"
import { WORKING_STATUSES, type TicketRun } from "./types"

/** Not more often than once per this many seconds per sprint run (a user has one active run, so: per user). */
export const RECONCILE_THROTTLE_SECONDS = 60
/** Pages of 100 pull requests read when looking for a PR whose events were lost (newest update first). */
const RECENT_PULLS_PAGES = 3

export type ReconcileResult = { ran: boolean }

/** Tickets that make GitHub state worth re-reading: every ticket in work (open, in progress, in review); done and locked ones are not. */
const needsCheck = (t: TicketRun) => WORKING_STATUSES.includes(t.status)

/**
 * Safety net for lost and late webhooks, called when Home, Board or Ticket is opened (wired in part C).
 * Throttled atomically (claimReconcile), then for the active sprint run:
 *   - the PR of a ticket is read by number: merged -> same handling as the webhook; closed unmerged -> unlinked;
 *     open with a new head -> head recorded;
 *   - a ticket in work without a PR (a lost `opened`): PRs of any state, newest update first, are matched by the three rules
 *     (branch, title, the only open one); an open one is linked, a merged one is linked and the ticket is closed by the same
 *     handling as the webhook (older PRs first, so that a ticket merged first unlocks the next);
 *   - the last finished grade run of the head commit that is not counted yet -> same handling as workflow_run.
 * GitHub errors are logged per step and never thrown: the page shows the stored state.
 */
export async function reconcile(deps: TicketDeps, userId: string): Promise<ReconcileResult> {
  try {
    const run = await deps.store.findActiveSprintRunForUser(userId)
    if (!run) return { ran: false }
    const loop = await loadLoop(deps, run)
    if (!loop || !loop.tickets.some(needsCheck)) return { ran: false }
    if (!(await deps.store.claimReconcile(run.id, RECONCILE_THROTTLE_SECONDS, nowOf(deps)))) return { ran: false }

    await reconcilePulls(deps, loop)
    return { ran: true }
  } catch (error) {
    console.error(`[tickets] reconcile failed: ${errorText(error)}`)
    return { ran: false }
  }
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (error) {
    console.error(`[tickets] reconcile ${name} failed: ${errorText(error)}`)
  }
}

async function reconcilePulls(deps: TicketDeps, loop: Loop): Promise<void> {
  // Tickets with a PR: state by number.
  for (const ticket of loop.tickets.filter((t) => needsCheck(t) && t.pr_number !== null)) {
    await step(`pr ${ticket.code}`, () => reconcileLinkedPull(deps, loop, ticket))
  }
  // Tickets in work without a PR: look for one among the recent PRs of any state.
  const loose = (await deps.store.listTicketRuns(loop.run.id)).filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number === null)
  if (loose.length === 0) return
  await step("recent pulls", async () => {
    // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests (state=all, sort=updated, direction=desc)
    const recent = (await deps.gh.listRecentPulls(loop.repo, RECENT_PULLS_PAGES)).sort((a, b) => a.number - b.number)
    for (const pr of recent) {
      // Closed without merge: nothing to link. Others are read against the stored state of this moment (a merge above may unlock a ticket).
      if (pr.state === "closed" && !pr.merged) continue
      const fresh = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
      if (fresh.tickets.some((t) => t.pr_number === pr.number)) continue
      const linked = await linkPullRequest(deps, fresh, pr, true)
      if (!linked) continue
      if (pr.merged) await completeMerge(deps, fresh, linked, pr.mergedAt)
      else await reconcileGrade(deps, loop, linked)
    }
  })
}

async function reconcileLinkedPull(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<void> {
  const prNumber = ticket.pr_number
  if (prNumber === null) return
  const pr = await deps.gh.getPull(loop.repo, prNumber)
  if (!pr) {
    console.info(`[tickets] reconcile: PR #${prNumber} of ${ticket.code} not found`)
    return
  }
  if (!isOwnPull(loop, pr)) {
    console.info(`[tickets] reconcile: PR #${prNumber} of ${ticket.code} has its head outside this repository`)
    return
  }
  if (pr.merged) {
    await completeMerge(deps, loop, ticket, pr.mergedAt)
    return
  }
  if (pr.state === "closed") {
    await deps.store.unlinkPr(ticket.id, prNumber)
    return
  }
  const linked = await linkPullRequest(deps, loop, pr, true)
  if (linked) await reconcileGrade(deps, loop, linked)
}

/** The newest finished, not cancelled grade run of the current head commit; counted only if it is not counted yet. */
async function reconcileGrade(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<void> {
  if (!ticket.head_sha || ticket.pr_number === null) return
  const runs = await deps.gh.listGradeRuns(loop.repo, ticket.head_sha)
  const latest = runs.find((r) => r.conclusion !== null && r.conclusion !== "cancelled" && r.headRepoId === loop.run.repo_id)
  if (!latest) return
  await processGradeRun(deps, loop, ticket, {
    id: latest.id,
    attempt: latest.attempt,
    headSha: latest.headSha,
    url: latest.url,
    completedAt: latest.completedAt,
  })
}
