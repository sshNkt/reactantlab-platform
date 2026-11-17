import { errorText, nowOf, type TicketDeps } from "./deps"
import { processGradeRun } from "./grade"
import { isOwnPull, linkPullRequest } from "./link"
import { loadLoop, type Loop } from "./loop"
import { completeMerge } from "./merge"
import { WORKING_STATUSES, type TicketRun } from "./types"

/** Not more often than once per this many seconds per sprint run (a user has one active run, so: per user). */
export const RECONCILE_THROTTLE_SECONDS = 60
const OPEN_PULLS_LIMIT = 30

export type ReconcileResult = { ran: boolean }

/** Tickets that make GitHub state worth re-reading: in progress or in review, and open ones that already have a PR. */
const needsCheck = (t: TicketRun) => t.status === "in_progress" || t.status === "in_review" || (t.status === "open" && t.pr_number !== null)

/**
 * Safety net for lost and late webhooks, called when Home, Board or Ticket is opened (wired in part C).
 * Throttled atomically (claimReconcile), then for the active sprint run:
 *   - the PR of a ticket is read by number: merged -> same handling as the webhook; closed unmerged -> unlinked;
 *     open with a new head -> head recorded;
 *   - a ticket in work without a PR: open PRs are matched by the three rules (branch, title, the only one);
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
  // Tickets in work without a PR: try to link an open PR.
  const loose = (await deps.store.listTicketRuns(loop.run.id)).filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number === null)
  if (loose.length > 0) {
    await step("open pulls", async () => {
      const fresh = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
      const known = new Set(fresh.tickets.map((t) => t.pr_number))
      for (const pr of await deps.gh.listOpenPulls(loop.repo, OPEN_PULLS_LIMIT)) {
        if (known.has(pr.number)) continue
        const linked = await linkPullRequest(deps, fresh, pr, true)
        if (linked) await reconcileGrade(deps, loop, linked)
      }
    })
  }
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
