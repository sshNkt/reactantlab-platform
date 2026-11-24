import type { TicketDeps } from "./deps"
import type { PullInfo } from "./github"
import type { Loop } from "./loop"
import type { ExpectedRevision } from "./types"

/** The revision to send for `ticketRunId`: only one that was reported for THAT row (revisions of different rows are unrelated). */
export const expectedRevisionFor = (expected: ExpectedRevision | undefined, ticketRunId: string): number | undefined =>
  expected?.ticketRunId === ticketRunId ? expected.revision : undefined

/** Re-reads of a PR after a `same_time_conflict`, at most (the first attempt is not counted). */
export const MAX_REREADS = 2

/**
 * The database refused a write of a PR snapshot because it carries the same `updated_at` as the recorded one but a different state
 * (`updated_at` has a resolution of one second, so the order is unknown). Nothing was written. The caller re-reads the PR and repeats
 * (`withFreshPull`) with `expectedRevision` = the revision of the row the conflict reported: the database lets the write through only
 * if the row is STILL at that revision (nothing was written since the conflict), because a snapshot read after the conflict is not older
 * than the recorded one, but another handler may have recorded an even fresher snapshot of the same second before this write. In that
 * case the conflict comes back with the new revision, and the loop reads again (at most MAX_REREADS times); then the error goes up: the webhook claim is released, but GitHub does not
 * redeliver a failed delivery by itself
 * (https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries), so the reconcile heals it.
 */
export class SameTimeConflictError extends Error {
  constructor(
    what: string,
    /** The row at the conflict and its revision (the repeat must find THAT row at this revision). */
    readonly expected: ExpectedRevision,
  ) {
    super(`same_time_conflict: ${what}`)
    this.name = "SameTimeConflictError"
  }
}

/**
 * Runs `act` with a snapshot of the PR; on a same-time conflict the PR is read again (get a pull request) and `act` runs again with
 * the fresh snapshot (carrying `expectedRevision`) and the tickets re-read from the store, at most MAX_REREADS times. A PR that is gone (404) ends the loop quietly.
 * Any other error, and a conflict that survives the re-reads, is thrown.
 */
export async function withFreshPull<T>(deps: TicketDeps, loop: Loop, first: PullInfo, act: (pr: PullInfo, loop: Loop) => Promise<T>): Promise<T | undefined> {
  let pr = first
  let current = loop
  for (let reread = 0; ; reread++) {
    try {
      return await act(pr, current)
    } catch (error) {
      if (!(error instanceof SameTimeConflictError) || reread >= MAX_REREADS) throw error
      const again = await deps.gh.getPull(loop.repo, pr.number)
      if (!again) return undefined
      pr = { ...again, expectedRevision: error.expected }
      current = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
    }
  }
}
