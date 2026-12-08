import { nowOf, type TicketDeps } from "./deps"
import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { GithubRateLimitError, logError } from "./errors"
import { reconcileRunsFor } from "./grade"
import { SAFE_BRANCH, ticketCodeOfBranch } from "./branch"
import { DEFAULT_BRANCH } from "./github"
import { isOurApp } from "./kai-author"
import { ensureKaiPulls } from "./kai-pr"
import { isOwnPull, linkPullRequest, matchByName, unlinkAndRebind } from "./link"
import { recordBranchPush } from "./push"
import { loadLoop, type Loop } from "./loop"
import { ensureMemorySafe } from "@/lib/memory/ensure"
import { ensureStandupsSafe } from "./standups"
import { recordBlockSafe } from "./record-block"
import { handleMergedPull } from "./merge"
import { withFreshPull } from "./observed"
import { WORKING_STATUSES, type TicketRun } from "./types"

/** Not more often than once per this many seconds per sprint run (a user has one active run, so: per user). */
export const RECONCILE_THROTTLE_SECONDS = 60
/** Pages of 100 branches read when looking for the branch of a ticket. */
const BRANCH_PAGES = 3
/** Branches of one ticket compared with main, at most (names are free after `<prefix>-NNN-`). */
const BRANCHES_PER_TICKET = 5
export { SAFE_BRANCH }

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
 *   - the finished grade runs of the head commit (the report of a run must name the PR), if not counted yet -> same handling as workflow_run.
 * GitHub errors are logged per step (code and status only) and do not stop the other steps: the page shows the stored state.
 * Exception: `GithubRateLimitError` (403 / 429 with the limit used up) is thrown out of `reconcile`; the sweep stops on it and
 * the screen just does not go on.
 */
export async function reconcile(deps: TicketDeps, userId: string, options: ReconcileOptions = {}): Promise<ReconcileResult> {
  try {
    // RL-25: while the pause after the GitHub rate limit runs, nothing asks GitHub: the screen shows what is stored and the throttle is not used up.
    if (await deps.pause?.isPaused()) return { ran: false }
    const run = options.runId ? await deps.store.getSprintRun(options.runId) : await deps.store.findActiveSprintRunForUser(userId)
    if (!run || run.completed_at !== null || run.repo_id === null || run.user_id !== userId) return { ran: false }
    // RL-17: access to this repository was taken away and it is archived; GitHub answers 403 there, which must not read as "user gone".
    if (run.access_revoked_at) return { ran: false }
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
    // Before the branches: Kai's own commit must be recorded as a known head before the branch scan looks at it.
    await step("kai pr", async () => {
      await ensureKaiPulls(deps, loop)
      loop = { ...loop, tickets: await deps.store.listTicketRuns(run.id) }
    })
    await step("branches", () => reconcileBranches(deps, loop))
    await reconcilePulls(deps, loop)
    await step("merged without passing", () => reconcileUnpassedMerges(deps, loop))
    // RL-09: the review record of a result that has none (lost hook, redelivery). Idempotent; an error does not stop the reconcile.
    await step("reviews", async () => {
      for (const ticket of await deps.store.listTicketRuns(run.id)) await deps.reviews?.ensureForTicket(ticket)
    })
    // RL-30: the fact of a block of the current result that was not written (the write after the grade failed). Idempotent; never throws.
    await step("blocks", async () => {
      for (const ticket of await deps.store.listTicketRuns(run.id)) {
        const result = ticket.tests_result
        if (result?.block_reason && ticket.head_sha === result.head_sha && ticket.pr_number === (result.pr_number ?? null)) await recordBlockSafe(deps.store, ticket, run.user_id, result)
      }
    })
    // A ticket that a merge (or the settle above) opened: its standup. Idempotent, never throws.
    await ensureStandupsSafe(deps, run.id)
    // RL-11: the team memory of the user, recomputed from the history (heals a write that failed at the merge). Idempotent, never throws.
    await ensureMemorySafe(deps.memory, { userId: run.user_id, sprintRunId: run.id })
    return { ran: true }
  } catch (error) {
    // The GitHub rate limit is not a failure of this run: it goes up, so that the sweep stops and the screen does not go on.
    if (error instanceof GithubRateLimitError) {
      await deps.pause?.remember(error)
      throw error
    }
    if (await logUnlessUserGone(error, userId, "reconcile")) return { ran: false }
    logError("reconcile failed", error)
    return { ran: false, failed: true }
  }
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (error) {
    // The rate limit is never swallowed: the next steps would only hit it again.
    if (error instanceof GithubRateLimitError) throw error
    logError(`reconcile ${name} failed`, error)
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
      await unlinkAndRebind(deps, current, own, number, snapshot.updatedAt, snapshot.expectedRevision)
      return
    }
    if (snapshot.merged) {
      await handleMergedPull(deps, current, own, { number, headSha: snapshot.headSha, mergedAt: snapshot.mergedAt, baseRef: snapshot.baseRef, updatedAt: snapshot.updatedAt })
      return
    }
    if (snapshot.state === "closed") {
      await unlinkAndRebind(deps, current, own, number, snapshot.updatedAt, snapshot.expectedRevision)
      return
    }
    const linked = await linkPullRequest(deps, current, snapshot, true)
    if (linked) await reconcileGrade(deps, loop, linked)
  })
}

/**
 * Finished grade runs of the current head commit are candidates (the commit only selects them); the report of a run proves the PR.
 * A run whose report names another PR is skipped, the next one is tried (reconcileRunsFor). Counted only if not counted yet.
 */
async function reconcileGrade(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<void> {
  if (!ticket.head_sha || ticket.pr_number === null) return
  await reconcileRunsFor(deps, loop, ticket, await deps.gh.listGradeRuns(loop.repo, ticket.head_sha), ticket.head_sha)
}

/**
 * Steps Branch and Push for a ticket whose push event was lost, or whose branch was pushed before the ticket opened.
 * Every ticket in work (open, in progress, in review) is checked. A branch `<prefix>-NNN-…` counts as pushed when its HEAD SHA is
 * not the one recorded for that branch (`ticket_runs.branch_obs`, read as `branch_heads`: { "<branch>": "<sha>" }) - the state of the branch, not a date
 * (a commit date is the user's clock, and an old commit pushed to a new branch has an old date). A branch that is not recorded
 * yet is new (so is one with a tombstone). RL-25: every record has the time of the observation (taken before the branches are listed);
 * a head is written only if that time is newer than the recorded one, so a late pass cannot roll back a newer webhook, and a branch that a
 * newer observation recorded meanwhile is skipped. A changed branch with commits that are not in main is a push (like the push webhook: setBranch + recordPush, feed
 * line once per branch); one without commits of its own (just created from main) marks nothing. Then the new head of every
 * changed branch is recorded, with the push or without it (a branch without commits gets new commits = a new sha).
 * Several changed branches at once: the ticket branch stays if it is among them, else the one that sorts last by name is taken
 * (without a date nothing tells which is the newest; the rule is fixed so the answer does not depend on the order GitHub lists them).
 * All of their heads are recorded together, so the next sweep finds nothing changed and the branch does not jump back and forth.
 * The push is written BEFORE the head: if the sweep stops in between (rate limit, a crash), the change is found again, and
 * recordBranchPush is repeatable (feed line by dedupe_key, push time only moves forward).
 * Limit: tickets that had branches before the heads were recorded meet their branches once as "changed" (one extra push record).
 * Documentation: list branches https://docs.github.com/en/rest/branches/branches#list-branches (name, commit.sha),
 * compare two commits https://docs.github.com/en/rest/commits/commits#compare-two-commits (ahead_by); Contents: read is enough.
 */
async function reconcileBranches(deps: TicketDeps, loop: Loop): Promise<void> {
  const tickets = (await deps.store.listTicketRuns(loop.run.id)).filter(needsCheck)
  if (tickets.length === 0) return
  // RL-25: the time of the observation is taken BEFORE GitHub is read; the database writes a head only if this time is newer than the recorded one.
  const observedAt = nowOf(deps)
  const branches = (await deps.gh.listBranches(loop.repo, BRANCH_PAGES)).filter((b) => SAFE_BRANCH.test(b.name))
  for (const ticket of tickets) {
    const changed = branches
      .filter((b) => ticketCodeOfBranch(tickets, b.name, loop.run.ticket_prefix) === ticket.code)
      .slice(0, BRANCHES_PER_TICKET)
      .filter((b) => ticket.branch_heads[b.name] !== b.sha)
    // Freshness is checked WITHOUT a write: a branch that a newer observation (a webhook that came while we listed) has recorded is left alone.
    const fresh: typeof changed = []
    for (const b of changed) if (!(await deps.store.isBranchObservationStale(ticket.id, b.name, observedAt))) fresh.push(b)
    if (fresh.length === 0) continue
    const pushed: string[] = []
    for (const b of fresh) {
      if ((await deps.gh.aheadBy(loop.repo, DEFAULT_BRANCH, b.name)) === 0) continue
      // Kai's own commit (code_review only) is not the student's push: author and committer of the head commit are both the bot of our App.
      // A rebase of the student over Kai's commit has a head of the student and counts. +1 request per changed branch of such a ticket.
      if (ticket.type === "code_review" && (await isKaiHead(deps, loop, b.sha))) continue
      pushed.push(b.name)
    }
    const chosen = ticket.branch !== null && pushed.includes(ticket.branch) ? ticket.branch : [...pushed].sort().at(-1)
    if (chosen !== undefined) await recordBranchPush(deps, loop, ticket, chosen, true)
    for (const b of fresh) await deps.store.recordBranchHead(ticket.id, b.name, b.sha, observedAt)
  }
}

/** Get a commit (https://docs.github.com/en/rest/commits/commits#get-a-commit): the head commit was made by the bot of our App as author AND committer. */
async function isKaiHead(deps: TicketDeps, loop: Loop, sha: string): Promise<boolean> {
  const authors = await deps.gh.getCommitAuthors(loop.repo, sha)
  return authors !== null && (await isOurApp(deps, authors.author)) && (await isOurApp(deps, authors.committer))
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
      await reconcileRunsFor(deps, loop, ticket, await deps.gh.listGradeRuns(loop.repo, merged.head_sha), merged.head_sha, merged)
    })
  }
}
