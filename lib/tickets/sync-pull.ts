import type { TicketDeps } from "./deps"
import { DEFAULT_BRANCH, type PullInfo } from "./github"
import { isOwnPull, linkPullRequest, unlinkAndRebind } from "./link"
import { handleMergedPull } from "./merge"
import type { Loop } from "./loop"

/**
 * Acts on the state of a pull request as GitHub has it NOW (a `PullInfo` from get-a-pull-request), never on a webhook payload:
 * deliveries can arrive late and out of order, so an old `synchronize` must not roll the head back and an old `closed` must not
 * unlink a PR that was reopened. The same function serves the webhook and any caller that has just read the PR.
 *
 *  - head not in this repository (fork), or base repository differs: ignored;
 *  - base is not main: never linked, never closes a ticket; if the PR is linked to a ticket (the base was changed after linking),
 *    it is unlinked: a PR that no longer goes into main must not keep the ticket "in review" or take part in its merge;
 *  - open: linked (`announce`: opened/reopened take over from an older PR of the ticket and write "You opened PR #N");
 *    the head and the in_review -> in_progress step on a new head are part of the database call;
 *  - closed and merged: `ticket_merge` with the head of the merge; only a PR that is linked to a ticket can close it
 *    (a merged PR that was never linked waits for the reconcile);
 *  - closed without merge: unlinked (another open PR of the ticket, if any, is linked instead).
 */
export async function applyPullState(deps: TicketDeps, loop: Loop, pr: PullInfo, announce: boolean): Promise<void> {
  if (!isOwnPull(loop, pr)) {
    console.info(`[tickets] pr #${pr.number}: head is not in this repository, ignored`)
    return
  }
  const ticket = loop.tickets.find((t) => t.pr_number === pr.number)

  if (pr.baseRef !== DEFAULT_BRANCH) {
    if (!ticket) {
      console.info(`[tickets] pr #${pr.number}: base is ${pr.baseRef}, not ${DEFAULT_BRANCH}, ignored`)
      return
    }
    if (await unlinkAndRebind(deps, loop, ticket, pr.number, pr.updatedAt, pr.expectedRevision)) console.info(`[tickets] pr #${pr.number}: base is now ${pr.baseRef}: unlinked from ${ticket.code}`)
    return
  }

  if (pr.state === "open") {
    await linkPullRequest(deps, loop, pr, announce)
    return
  }
  if (!ticket) {
    console.info(`[tickets] pr #${pr.number} closed: not linked to a ticket`)
    return
  }
  if (pr.merged) {
    const stamp = pr.mergedAt
    const mergedAt = stamp && Number.isFinite(Date.parse(stamp)) ? new Date(stamp).toISOString() : null
    await handleMergedPull(deps, loop, ticket, { number: pr.number, headSha: pr.headSha, mergedAt, baseRef: pr.baseRef, updatedAt: pr.updatedAt })
    return
  }
  if (await unlinkAndRebind(deps, loop, ticket, pr.number, pr.updatedAt, pr.expectedRevision)) console.info(`[tickets] pr #${pr.number} closed without merge: ${ticket.code} back in progress`)
}
