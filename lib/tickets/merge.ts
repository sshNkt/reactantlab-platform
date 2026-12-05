import { DEFAULT_BRANCH } from "./github"
import { ensureMemorySafe } from "@/lib/memory/ensure"
import { isoNow, type TicketDeps } from "./deps"
import type { Loop } from "./loop"
import type { TicketRun } from "./types"

export type MergedPull = { number: number; headSha: string; mergedAt: string | null; /** `base.ref` of the PR as GitHub has it now: only a merge into `main` counts. */ baseRef: string; /** `updated_at` of the PR snapshot. */ updatedAt: string }

/**
 * A PR of the ticket was merged: one call to the database (`ticket_merge`, one transaction).
 *  - The last counted report is a pass (no block) for exactly this PR and its merged head -> the ticket is done, the feed row
 *    `merged` is written and the sprint is settled (next ticket opened, day raised, sprint completed) in the same transaction.
 *    A repeated event (redelivery, reconcile, two handlers at once) finds the ticket done and changes nothing.
 *  - Otherwise the ticket stays in progress, the PR is unlinked (a new PR can be linked) and the merge is remembered in the ticket run
 *    (merged_pr_number, merged_head_sha) so that a later passing run of that head can close it (processMergedGradeRun); a
 *    `merged_unpassed` feed row (once per PR) is the history line. The day does not grow and the next ticket stays locked.
 * A merge into another branch than main never closes a ticket (checked here, from the state read from GitHub).
 * The conditions are checked in the database at the moment of the write, not from the copy of the ticket read here.
 */
export async function handleMergedPull(deps: TicketDeps, loop: Loop, ticket: TicketRun, pr: MergedPull): Promise<"done" | "unpassed" | "ignored"> {
  if (pr.baseRef !== DEFAULT_BRANCH) {
    console.info(`[tickets] pr #${pr.number} merged into a branch other than ${DEFAULT_BRANCH}: ${ticket.code} is not closed`)
    return "ignored"
  }
  const outcome = await deps.store.mergeTicket(ticket.id, { pr: pr.number, headSha: pr.headSha, mergedAt: pr.mergedAt ?? isoNow(deps), repoUrl: loop.repoUrl, observedAt: pr.updatedAt })
  if (outcome === "stale") {
    console.info(`[tickets] pr #${pr.number} merged: a newer state of the PR is recorded already, ${ticket.code} unchanged`)
    return "ignored"
  }
  if (outcome === "ignored") console.info(`[tickets] pr #${pr.number} merged: ${ticket.code} is not in work`)
  // RL-11: the ticket is closed (now or by an earlier call): the memory is recomputed from the history. Also on already_done, so that a failed write is repaired by a repeat. Never throws.
  if (outcome === "done" || outcome === "already_done") await ensureMemorySafe(deps.memory, { userId: ticket.user_id, sprintRunId: ticket.sprint_run_id })
  return outcome === "already_done" ? "done" : outcome
}
