import { errorText, type TicketDeps } from "./deps"
import { byCode, prUrl, type Loop } from "./loop"
import { ticketCodeFromBranch, ticketCodeFromTitle } from "./branch"
import { WORKING_STATUSES, type TicketRun } from "./types"

export type PullRef = { number: number; title: string; headRef: string; headSha: string; headRepoId: number | null }

/** Only PRs whose head branch is in the user's own repository count; PRs from forks of the public repository never do. */
export const isOwnPull = (loop: Loop, pr: { headRepoId: number | null }) => pr.headRepoId !== null && pr.headRepoId === loop.run.repo_id

const isWorking = (t: TicketRun) => WORKING_STATUSES.includes(t.status)

type Match = { ticket: TicketRun } | { ticket: null }

/** Branch `slot-NNN-…`, then `SLOT-NNN` in the title. A code that is not a ticket of this sprint does not match. */
function matchByName(loop: Loop, pr: PullRef): Match {
  for (const code of [ticketCodeFromBranch(pr.headRef), ticketCodeFromTitle(pr.title)]) {
    const ticket = byCode(loop, code)
    if (ticket) return { ticket }
  }
  return { ticket: null }
}

/**
 * Which ticket a PR belongs to: the ticket that already has this PR; (1) branch; (2) title; (3) the only ticket in
 * work without a PR, if this is also the only open PR of the repository (asked from GitHub).
 */
export async function findTicketForPull(deps: TicketDeps, loop: Loop, pr: PullRef): Promise<TicketRun | null> {
  const linked = loop.tickets.find((t) => t.pr_number === pr.number)
  if (linked) return linked
  const named = matchByName(loop, pr).ticket
  if (named) return named
  const candidates = loop.tickets.filter((t) => isWorking(t) && t.pr_number === null)
  if (candidates.length !== 1) return null
  const open = (await deps.gh.listOpenPulls(loop.repo, 100)).filter((p) => isOwnPull(loop, p))
  return open.length === 1 && open[0].number === pr.number ? candidates[0] : null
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
  const ticket = await findTicketForPull(deps, loop, pr)
  if (!ticket) {
    console.info(`[tickets] pr #${pr.number}: no ticket matches`)
    return null
  }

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

  const headChanged = ticket.head_sha !== null && ticket.head_sha !== pr.headSha
  // opened / reopened (announce): the newest open PR of the ticket takes over from an older one; a synchronize of the old PR, or a reopened older one, does not.
  if (!(await store.linkPr(ticket.id, pr.number, pr.headSha, announce ? "newer" : "keep"))) {
    console.info(`[tickets] pr #${pr.number}: ${ticket.code} has another PR`)
    return null
  }
  await store.markInProgress(ticket.id)
  if (headChanged && ticket.status === "in_review") await store.demoteFromReview(ticket.id)

  if (announce) {
    await store.addActivity({
      user_id: loop.run.user_id,
      sprint_run_id: loop.run.id,
      ticket_run_id: ticket.id,
      kind: "pr_opened",
      params: { pr: pr.number, ticket: ticket.code },
      url: prUrl(loop, pr.number),
      dedupe_key: `pr_opened:${pr.number}`,
    })
  }
  return { ...ticket, pr_number: pr.number, head_sha: pr.headSha }
}

/**
 * The linked PR was closed without a merge: it is unlinked (ticket back in progress); if the ticket has another open PR of its
 * own (by the branch / title rules, the highest number), that one is linked instead. A failure of the GitHub read is only
 * logged: the ticket is then without a PR, and the reconcile links the remaining open PR on its next cycle.
 */
export async function unlinkAndRebind(deps: TicketDeps, loop: Loop, ticket: TicketRun, closedNumber: number): Promise<boolean> {
  if (!(await deps.store.unlinkPr(ticket.id, closedNumber))) return false
  try {
    const open = (await deps.gh.listOpenPulls(loop.repo, 100)).filter(
      (p) => p.number !== closedNumber && isOwnPull(loop, p) && matchByName(loop, p).ticket?.id === ticket.id,
    )
    const next = open.sort((a, b) => b.number - a.number)[0]
    if (!next) return true
    const fresh = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
    await linkPullRequest(deps, fresh, next, false)
  } catch (error) {
    console.error(`[tickets] rebind after closing pr #${closedNumber} failed: ${errorText(error)}`)
  }
  return true
}
