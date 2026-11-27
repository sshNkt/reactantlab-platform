import { isoNow, type TicketDeps } from "./deps"
import type { PullAuthor } from "./github"
import { isOurApp } from "./kai-author"
import { GithubRateLimitError, logError } from "./errors"
import { DEFAULT_BRANCH } from "./github"
import { byCode, prUrl, type Loop } from "./loop"
import { ticketCodeFromBranch, ticketCodeFromTitle, ticketCodeOfBranch } from "./branch"
import { expectedRevisionFor, SameTimeConflictError, withFreshPull } from "./observed"
import { WORKING_STATUSES, type ExpectedRevision, type TicketRun } from "./types"

export type PullRef = { number: number; title: string; headRef: string; headSha: string; baseRef: string; headRepoId: number | null; baseRepoId: number | null; /** `created_at` of the PR (null: unknown); only the only-open rule reads it. */ createdAt: string | null; /** Author of the PR; when it is our App's bot user the PR is Kai's (not counted by the only-open rule). */ author?: PullAuthor; /** `updated_at` of the PR snapshot. */ updatedAt: string; /** Revision of the row at the same-time conflict this snapshot was re-read after. */ expectedRevision?: ExpectedRevision }

/** Only PRs whose head branch is in the user's own repository count; PRs from forks of the public repository never do. */
export const isOwnPull = (loop: { run: Pick<Loop["run"], "repo_id"> }, pr: { headRepoId: number | null; baseRepoId: number | null }) =>
  pr.headRepoId !== null && pr.headRepoId === loop.run.repo_id && pr.baseRepoId === pr.headRepoId

/** A conflict always carries the revision (the store checks it); a missing one is a bug, not a default. */
function conflictOf(ticketRunId: string, revision: number | null): ExpectedRevision {
  if (revision === null) throw new Error("same_time_conflict without a revision")
  return { ticketRunId, revision }
}

const isWorking = (t: TicketRun) => WORKING_STATUSES.includes(t.status)

type Reason = "branch" | "title" | "only-open"
type Match = { ticket: TicketRun; reason: Reason } | { ticket: null; reason: null }

/**
 * By the branch `<prefix>-NNN-…` (or the exact `branch_name` of a ticket with its own branch, e.g. Kai's); the title (`<PREFIX>-NNN`) is read only when the branch carries no code of the project at all
 * (CI picks the tests by the branch, so a branch with another code must not be bound by its title). A code that is not a ticket
 * of this sprint does not match.
 */
export function matchByName(loop: Loop, pr: Pick<PullRef, "title" | "headRef">): Match {
  const prefix = loop.run.ticket_prefix
  const branchCode = ticketCodeOfBranch(loop.tickets, pr.headRef, prefix)
  if (branchCode !== null) {
    const byBranch = byCode(loop, branchCode)
    return byBranch ? { ticket: byBranch, reason: "branch" } : { ticket: null, reason: null }
  }
  const byTitle = byCode(loop, ticketCodeFromTitle(pr.title, prefix))
  return byTitle ? { ticket: byTitle, reason: "title" } : { ticket: null, reason: null }
}

/**
 * The PR names a ticket (the code of the branch, else of the title) that is not a ticket of this sprint run, e.g. a PR of
 * the finished sprint 1 while sprint 2 is active in the same repository. Such a PR is nobody's here: it is neither linked nor taken
 * for the "only open PR" of a ticket in work, and it does not count among the open PRs of the only-open rule.
 */
export function namesOtherSprintTicket(loop: Loop, pr: Pick<PullRef, "title" | "headRef">): boolean {
  if (matchByName(loop, pr).ticket) return false
  const prefix = loop.run.ticket_prefix
  return (ticketCodeFromBranch(pr.headRef, prefix) ?? ticketCodeFromTitle(pr.title, prefix)) !== null
}

/**
 * Start of the current sprint run (`sprint_runs.created_at`), rounded down to the second: GitHub's `created_at` has second resolution,
 * so a PR opened in the very second of the start must pass. Null when the start is missing or invalid (then only-open is skipped).
 */
function sprintStart(loop: Loop): number | null {
  const start = loop.run.created_at ? Date.parse(loop.run.created_at) : NaN
  return Number.isFinite(start) ? Math.floor(start / 1000) * 1000 : null
}

/** Only-open rule: a PR counts if it was created at or after the start of this sprint run. An unknown or invalid `created_at` does not count. */
function createdInThisSprint(start: number, pr: Pick<PullRef, "createdAt">): boolean {
  const created = pr.createdAt ? Date.parse(pr.createdAt) : NaN
  return Number.isFinite(created) && created >= start
}

/**
 * Which ticket a PR belongs to, and why: the ticket that already has this PR (reason null); (1) branch; (2) title;
 * (3) the only ticket in work without a PR, if this is also the only open PR of the repository (asked from GitHub).
 */
async function findTicket(deps: TicketDeps, loop: Loop, pr: PullRef): Promise<{ ticket: TicketRun; reason: Reason | null } | null> {
  const linked = loop.tickets.find((t) => t.pr_number === pr.number)
  if (linked) return { ticket: linked, reason: null }
  const named = matchByName(loop, pr)
  if (named.ticket) return { ticket: named.ticket, reason: named.reason }
  // An explicit code of another sprint's ticket: never fall back to only-open.
  if (namesOtherSprintTicket(loop, pr)) return null
  const candidates = loop.tickets.filter((t) => isWorking(t) && t.pr_number === null)
  if (candidates.length !== 1) return null
  // Without a known start of the run no PR can be judged "new": only-open is skipped (a code in the branch or title still links).
  const start = sprintStart(loop)
  if (start === null) return null
  // Kai's PRs (author = our App) are not the student's: they do not count. PRs of other bots (Dependabot, ...) count as before.
  const candidatesOpen = (await deps.gh.listOpenPulls(loop.repo, 100)).filter((p) => isOwnPull(loop, p) && !namesOtherSprintTicket(loop, p) && createdInThisSprint(start, p))
  const kai = await Promise.all(candidatesOpen.map((p) => isOurApp(deps, p.author)))
  const open = candidatesOpen.filter((_, i) => !kai[i])
  return open.length === 1 && open[0].number === pr.number ? { ticket: candidates[0], reason: "only-open" } : null
}

export async function findTicketForPull(deps: TicketDeps, loop: Loop, pr: PullRef): Promise<TicketRun | null> {
  return (await findTicket(deps, loop, pr))?.ticket ?? null
}

/**
 * pull_request opened / reopened / synchronize (and the reconcile): binds the PR to its ticket and records the head.
 * `announce` writes "You opened PR #N" (opened/reopened and reconcile only; once per PR by the dedupe key).
 */
export async function linkPullRequest(deps: TicketDeps, loop: Loop, pr: PullRef, announce: boolean): Promise<TicketRun | null> {
  const { store } = deps
  if (!isOwnPull(loop, pr)) {
    console.info(`[tickets] pr #${pr.number}: head is not in this repository, ignored`)
    return null
  }
  // A PR that is linked already, but now names a ticket that is not of this sprint run (renamed, or linked before the rule existed):
  // the link is removed by the same path as for a closed PR or a changed base (`ticket_unlink_pr`, the ticket goes back to in progress,
  // another open PR of the ticket is bound instead, no feed row). A done ticket is left alone: its merged PR stays its record.
  const linkedTicket = loop.tickets.find((t) => t.pr_number === pr.number)
  if (linkedTicket && linkedTicket.status !== "done" && namesOtherSprintTicket(loop, pr)) {
    if (await unlinkAndRebind(deps, loop, linkedTicket, pr.number, pr.updatedAt, pr.expectedRevision)) {
      console.info(`[tickets] pr #${pr.number}: names a ticket of another sprint: unlinked from ${linkedTicket.code}`)
    }
    return null
  }
  const found = await findTicket(deps, loop, pr)
  if (!found) {
    console.info(`[tickets] pr #${pr.number}: no ticket matches`)
    return null
  }
  const { ticket, reason } = found

  if (ticket.status === "locked") {
    const before = loop.tickets.filter((t) => t.position < ticket.position).at(-1)
    await store.addActivity({
      user_id: loop.run.user_id,
      sprint_run_id: loop.run.id,
      ticket_run_id: null,
      kind: "pr_not_linked",
      params: { pr: pr.number, ticket: ticket.code, after: before?.code ?? "" },
      url: prUrl(loop, pr.number),
      dedupe_key: `pr_not_linked:${pr.number}`,
    })
    return null
  }
  if (ticket.status === "done") {
    console.info(`[tickets] pr #${pr.number}: ${ticket.code} is done already`)
    return null
  }

  // opened / reopened (announce): the newest open PR of the ticket takes over from an older one; a synchronize of the old PR, or a reopened older one, does not.
  // One transaction in the database: the conditions (ticket in work, base is main, no other PR) are checked at the moment of the write;
  // open -> in_progress and in_review -> in_progress after a new head are part of it.
  const outcome = await store.linkPr(ticket.id, { pr: pr.number, headSha: pr.headSha, base: pr.baseRef, prBranch: pr.headRef, observedAt: pr.updatedAt, expectedRevision: expectedRevisionFor(pr.expectedRevision, ticket.id), mode: announce ? "newer" : "keep" })
  if (outcome.reason === "same_time_conflict") throw new SameTimeConflictError(`link pr #${pr.number}`, conflictOf(ticket.id, outcome.revision))
  if (outcome.reason === "stale") return null
  if (!outcome.linked) {
    console.info(`[tickets] pr #${pr.number}: not linked to ${ticket.code} (another PR, base is not ${DEFAULT_BRANCH}, or the ticket left the work)`)
    return null
  }
  // Why this ticket (branch, title, only-open): no payload, only the PR number, the ticket code and the rule.
  if (reason) console.info(`[tickets] linked PR #${pr.number} to ${ticket.code} by ${reason}`)

  // Kai's PR (code_review ticket, opened by the App): it also counts as the step Branch (the branch exists because of it),
  // and the feed line says who opened it. A PR of the same ticket opened by the student is an ordinary one.
  const kai = ticket.type === "code_review" && (await isOurApp(deps, pr.author))
  if (kai) await store.recordBranch(ticket.id, pr.headRef, isoNow(deps))
  if (announce) {
    await store.addActivity({
      user_id: loop.run.user_id,
      sprint_run_id: loop.run.id,
      ticket_run_id: ticket.id,
      kind: kai ? "kai_pr_opened" : "pr_opened",
      params: { pr: pr.number, ticket: ticket.code },
      url: prUrl(loop, pr.number),
      dedupe_key: kai ? `kai_pr_opened:${pr.number}` : `pr_opened:${pr.number}`,
    })
  }
  return { ...ticket, pr_number: pr.number, head_sha: pr.headSha }
}

/**
 * The linked PR was closed without a merge: it is unlinked (ticket back in progress); if the ticket has another open PR of its
 * own (by the branch / title rules, the highest number), that one is linked instead. A failure of the GitHub read is only
 * logged: the ticket is then without a PR, and the reconcile links the remaining open PR on its next cycle. The GitHub rate limit is
 * the exception: it is thrown (the unlink is already written; for the webhook that is a failed delivery, the reconcile heals it).
 */
export async function unlinkAndRebind(deps: TicketDeps, loop: Loop, ticket: TicketRun, closedNumber: number, observedAt: string, expected?: ExpectedRevision): Promise<boolean> {
  const unlinked = await deps.store.unlinkPr(ticket.id, closedNumber, observedAt, expectedRevisionFor(expected, ticket.id))
  if (unlinked.reason === "same_time_conflict") throw new SameTimeConflictError(`unlink pr #${closedNumber}`, conflictOf(ticket.id, unlinked.revision))
  if (!unlinked.unlinked) return false
  try {
    const open = (await deps.gh.listOpenPulls(loop.repo, 100)).filter(
      (p) => p.number !== closedNumber && isOwnPull(loop, p) && matchByName(loop, p).ticket?.id === ticket.id,
    )
    const next = open.sort((a, b) => b.number - a.number)[0]
    if (!next) return true
    const fresh = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
    // A same-time conflict (the PR was recorded under this very second as displaced / closed) re-reads the PR; only a PR that is still open is bound.
    await withFreshPull(deps, fresh, next, async (snapshot, current) => {
      if (snapshot.state !== "open" || snapshot.merged) return
      await linkPullRequest(deps, current, snapshot, false)
    })
  } catch (error) {
    // The rate limit stops the whole round; any other failure of the rebind is only logged (the next reconcile retries).
    if (error instanceof GithubRateLimitError) throw error
    logError("rebind after closing pr failed", error)
  }
  return true
}
