import { errorText, nowOf, type TicketDeps } from "./deps"
import { processGradeRun, processMergedGradeRun } from "./grade"
import { ticketCodeFromBranch } from "./branch"
import { DEFAULT_BRANCH, GRADED_EVENT } from "./github"
import { isOwnPull, linkPullRequest, matchByName, unlinkAndRebind } from "./link"
import { recordBranchPush } from "./push"
import { loadLoop, type Loop } from "./loop"
import { handleMergedPull } from "./merge"
import { withFreshPull } from "./observed"
import { WORKING_STATUSES, type TicketRun } from "./types"

/** Not more often than once per this many seconds per sprint run (a user has one active run, so: per user). */
export const RECONCILE_THROTTLE_SECONDS = 60
/** Pages of 100 branches read when looking for the branch of a ticket. */
const BRANCH_PAGES = 3
/** Branches of one ticket compared with main, at most (names are free after `<prefix>-NNN-`). */
const BRANCHES_PER_TICKET = 5
/** Same set of characters as a safe ref in a compare URL: others are skipped. */
const SAFE_BRANCH = /^[A-Za-z0-9._-]+$/

/** Pages of 100 pull requests read when looking for a PR whose events were lost (newest update first). */
const RECENT_PULLS_PAGES = 3

export type ReconcileResult = { ran: boolean; /** Only set when something threw (store error): lets the sweep count it. */ failed?: true }
export type ReconcileOptions = {
  /**
   * The periodic sweep: a run with nothing to check is still marked as looked at (reconciled_at), so that it goes to the end of the
   * queue and does not keep the front place over runs that have work.
   */
  sweep?: boolean
  /** Reconcile exactly this sprint run (the sweep), not the lowest active one of the user. */
  runId?: string
}

/** Tickets that make GitHub state worth re-reading: every ticket in work (open, in progress, in review); done and locked ones are not. */
const needsCheck = (t: TicketRun) => WORKING_STATUSES.includes(t.status)

/** A sprint that is not settled: all tickets done (but not completed), or a locked ticket with everything before it done (nothing opened it). */
const needsSettle = (tickets: TicketRun[], currentDay: number) =>
  tickets.length > 0 &&
  (tickets.every((t) => t.status === "done") ||
    tickets.some((t) => t.status === "locked" && tickets.every((o) => o.position >= t.position || o.status === "done")) ||
    // The day lags behind the done tickets (older code opened the next ticket and failed before raising the day).
    currentDay < Math.min(1 + tickets.filter((t) => t.status === "done").length, tickets.length))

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
export async function reconcile(deps: TicketDeps, userId: string, options: ReconcileOptions = {}): Promise<ReconcileResult> {
  try {
    const run = options.runId ? await deps.store.getSprintRun(options.runId) : await deps.store.findActiveSprintRunForUser(userId)
    if (!run || run.completed_at !== null || run.repo_id === null || run.user_id !== userId) return { ran: false }
    const first = await loadLoop(deps, run)
    if (!first) return { ran: false }
    if (!(first.tickets.some(needsCheck) || needsSettle(first.tickets, run.current_day))) {
      if (options.sweep) await deps.store.claimReconcile(run.id, RECONCILE_THROTTLE_SECONDS, nowOf(deps))
      return { ran: false }
    }
    if (!(await deps.store.claimReconcile(run.id, RECONCILE_THROTTLE_SECONDS, nowOf(deps)))) return { ran: false }

    // A ticket that is done while the next one is still locked (a state left by older code, or a lost call) is settled first
    // (`sprint_settle`, idempotent); the steps below then see the opened ticket.
    let loop = first
    if (needsSettle(first.tickets, run.current_day)) {
      await step("settle sprint", async () => {
        await deps.store.settleSprint(run.id)
        loop = { ...first, tickets: await deps.store.listTicketRuns(run.id) }
      })
    }
    await step("branches", () => reconcileBranches(deps, loop))
    await reconcilePulls(deps, loop)
    await step("merged without passing", () => reconcileUnpassedMerges(deps, loop))
    return { ran: true }
  } catch (error) {
    console.error(`[tickets] reconcile failed: ${errorText(error)}`)
    return { ran: false, failed: true }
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
  // Tickets in work that have a PR: a newer open PR of the same ticket (its `opened` was lost) takes over.
  await step("newer pulls", () => reconcileNewerPulls(deps, loop))
  // Tickets in work without a PR: look for one among the recent PRs of any state.
  const loose = (await deps.store.listTicketRuns(loop.run.id)).filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number === null)
  if (loose.length === 0) return
  await step("recent pulls", async () => {
    // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests (state=all, sort=updated, direction=desc)
    // Merged without passing tests: remembered already, and a late pass is handled by reconcileUnpassedMerges. Linking them
    // again here would bind and unbind the old PR on every reconcile (and break a synchronize of the new PR meanwhile).
    // The history (feed rows) is read too: a merge judged earlier must not be judged again after a newer one replaced its record.
    const remembered = new Set([
      ...(await deps.store.listUnpassedMerges(loop.run.id)).map((m) => m.pr),
      ...(await deps.store.listUnpassedPrNumbers(loop.run.id)),
    ])
    const recent = (await deps.gh.listRecentPulls(loop.repo, RECENT_PULLS_PAGES)).sort((a, b) => a.number - b.number)
    for (const pr of recent) {
      // Closed without merge: nothing to link. Others are read against the stored state of this moment (a merge above may unlock a ticket).
      if (pr.state === "closed" && !pr.merged) continue
      if (remembered.has(pr.number)) continue
      await withFreshPull(deps, loop, pr, async (snapshot, current) => {
        // The state is judged on THE snapshot of this attempt: a re-read may show a PR that was closed meanwhile.
        if (snapshot.state === "closed" && !snapshot.merged) return
        const fresh = { ...current, tickets: await deps.store.listTicketRuns(loop.run.id) }
        if (fresh.tickets.some((t) => t.pr_number === snapshot.number)) return
        const linked = await linkPullRequest(deps, fresh, snapshot, true)
        if (!linked) return
        if (snapshot.merged) await handleMergedPull(deps, fresh, linked, { number: snapshot.number, headSha: snapshot.headSha, mergedAt: snapshot.mergedAt, baseRef: snapshot.baseRef, updatedAt: snapshot.updatedAt })
        else await reconcileGrade(deps, loop, linked)
      })
    }
  })
}

/**
 * A ticket with a linked PR whose newer open PR (branch `<prefix>-NNN-…`, then the title) was never seen: the newest such PR is read
 * again by number (fresh state) and linked in mode "newer" (database function: base = main, ticket in work, only a higher number replaces).
 * One list of open PRs for all tickets.
 */
async function reconcileNewerPulls(deps: TicketDeps, loop: Loop): Promise<void> {
  const linked = (await deps.store.listTicketRuns(loop.run.id)).filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number !== null)
  if (linked.length === 0) return
  // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests (state=open)
  const open = (await deps.gh.listOpenPulls(loop.repo, 100)).filter((p) => isOwnPull(loop, p))
  for (const ticket of linked) {
    const current = ticket.pr_number as number
    const candidate = open
      .filter((p) => p.number > current && p.baseRef === DEFAULT_BRANCH && matchByName(loop, p).ticket?.id === ticket.id)
      .sort((a, b) => b.number - a.number)[0]
    if (!candidate) continue
    await step(`newer pr ${ticket.code}`, async () => {
      const pr = await deps.gh.getPull(loop.repo, candidate.number)
      if (!pr) return
      await withFreshPull(deps, loop, pr, async (snapshot, current) => {
        // Open, not merged, base main: judged on the snapshot of this attempt (a re-read may differ).
        if (snapshot.state !== "open" || snapshot.merged || snapshot.baseRef !== DEFAULT_BRANCH) return
        const fresh = { ...current, tickets: await deps.store.listTicketRuns(loop.run.id) }
        const relinked = await linkPullRequest(deps, fresh, snapshot, true)
        if (relinked) await reconcileGrade(deps, loop, relinked)
      })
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
  await withFreshPull(deps, loop, pr, async (snapshot, current) => {
    if (!isOwnPull(loop, snapshot)) {
      console.info(`[tickets] reconcile: PR #${prNumber} of ${ticket.code} has its head outside this repository`)
      return
    }
    const own = current.tickets.find((t) => t.id === ticket.id) ?? ticket
    const number = snapshot.number
    // Linked PR whose base is not main (the base was changed after linking, the event was lost): it does not count any more.
    if (snapshot.baseRef !== DEFAULT_BRANCH) {
      await unlinkAndRebind(deps, current, own, number, snapshot.updatedAt, snapshot.reread === true)
      return
    }
    if (snapshot.merged) {
      await handleMergedPull(deps, current, own, { number, headSha: snapshot.headSha, mergedAt: snapshot.mergedAt, baseRef: snapshot.baseRef, updatedAt: snapshot.updatedAt })
      return
    }
    if (snapshot.state === "closed") {
      await unlinkAndRebind(deps, current, own, number, snapshot.updatedAt, snapshot.reread === true)
      return
    }
    const linked = await linkPullRequest(deps, current, snapshot, true)
    if (linked) await reconcileGrade(deps, loop, linked)
  })
}

/** The newest finished, not cancelled grade run of the current head commit; counted only if it is not counted yet. */
async function reconcileGrade(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<void> {
  if (!ticket.head_sha || ticket.pr_number === null) return
  const runs = await deps.gh.listGradeRuns(loop.repo, ticket.head_sha)
  const latest = runs.find((r) => r.conclusion !== null && r.conclusion !== "cancelled" && r.event === GRADED_EVENT && r.headRepoId === loop.run.repo_id)
  if (!latest) return
  await processGradeRun(deps, loop, ticket, {
    id: latest.id,
    attempt: latest.attempt,
    headSha: latest.headSha,
    url: latest.url,
    completedAt: latest.completedAt,
  })
}

/**
 * Steps Branch and Push for a ticket whose push event was lost, or whose branch was pushed before the ticket opened:
 * a branch `<prefix>-NNN-…` of an open / in progress ticket with commits that are not in main marks Branch and Push, like the push
 * webhook (same writes and feed line, once). A branch without commits of its own (just created from main) marks nothing.
 * A ticket that has both steps already is checked too: the ticket branch is the last branch with a push, so a branch with commits
 * whose last commit is newer than the recorded push (pushed_at, else branch_pushed_at) is recorded as a new push (setBranch + recordPush).
 * Documentation: list branches https://docs.github.com/en/rest/branches/branches#list-branches,
 * compare two commits https://docs.github.com/en/rest/commits/commits#compare-two-commits (ahead_by),
 * get a commit https://docs.github.com/en/rest/commits/commits#get-a-commit (commit.committer.date); Contents: read is enough.
 */
async function reconcileBranches(deps: TicketDeps, loop: Loop): Promise<void> {
  const tickets = (await deps.store.listTicketRuns(loop.run.id)).filter((t) => t.status === "open" || t.status === "in_progress")
  if (tickets.length === 0) return
  const names = (await deps.gh.listBranchNames(loop.repo, BRANCH_PAGES)).filter((n) => SAFE_BRANCH.test(n))
  for (const ticket of tickets) {
    const candidates = names.filter((n) => ticketCodeFromBranch(n, loop.run.ticket_prefix) === ticket.code).slice(0, BRANCHES_PER_TICKET)
    const missingStep = ticket.branch_pushed_at === null || ticket.pushed_at === null
    if (missingStep) {
      for (const name of candidates) {
        if ((await deps.gh.aheadBy(loop.repo, DEFAULT_BRANCH, name)) > 0) {
          await recordBranchPush(deps, loop, ticket, name, true)
          break
        }
      }
      continue
    }
    // Both steps are filled: only a push that is newer than the recorded one counts. The last commit date is the user's machine
    // time, so it is only compared with the recorded server time; a branch without a readable date is skipped, and so is a date in
    // the future (wrong clock, GIT_COMMITTER_DATE): it would look "newer" on every sweep. Limit: the push webhook is the main source,
    // this only catches a lost one, and a commit dated before the recorded push is not noticed.
    const now = nowOf(deps).getTime()
    const recorded = Date.parse(ticket.pushed_at ?? ticket.branch_pushed_at ?? "")
    let newest: { name: string; at: number } | null = null
    for (const name of candidates) {
      if ((await deps.gh.aheadBy(loop.repo, DEFAULT_BRANCH, name)) <= 0) continue
      const at = Date.parse((await deps.gh.lastCommitAt(loop.repo, name)) ?? "")
      if (Number.isNaN(at) || at > now || !(at > recorded)) continue
      if (!newest || at > newest.at) newest = { name, at }
    }
    if (newest) await recordBranchPush(deps, loop, ticket, newest.name, true)
  }
}

/**
 * A PR merged without passing tests is waiting for a pass of its head: the newest finished run of exactly that head, from this
 * repository, goes through the same checks as the workflow_run event (processMergedGradeRun).
 */
async function reconcileUnpassedMerges(deps: TicketDeps, loop: Loop): Promise<void> {
  const merges = await deps.store.listUnpassedMerges(loop.run.id)
  if (merges.length === 0) return
  const tickets = await deps.store.listTicketRuns(loop.run.id)
  for (const merged of merges) {
    const ticket = tickets.find((t) => t.id === merged.ticket_run_id)
    if (!ticket || !WORKING_STATUSES.includes(ticket.status)) continue
    await step(`late run ${ticket.code}`, async () => {
      const runs = await deps.gh.listGradeRuns(loop.repo, merged.head_sha)
      const latest = runs.find((r) => r.conclusion !== null && r.conclusion !== "cancelled" && r.event === GRADED_EVENT && r.headRepoId === loop.run.repo_id && r.headSha === merged.head_sha)
      if (!latest) return
      await processMergedGradeRun(deps, loop, merged, { id: latest.id, attempt: latest.attempt, headSha: latest.headSha, url: latest.url, completedAt: latest.completedAt })
    })
  }
}
