import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { logError } from "./errors"
import type { TicketStore } from "./store"
import type { TestsResult, TicketRun } from "./types"

/**
 * RL-30: writes the fact "this head of this PR was blocked, for this reason" (`ticket_blocks`). It is the source of the team memory and of
 * the retro; `reviews.block_reason` is not (a new grade run overwrites it). Never throws: the reconcile calls it again and the unique key
 * makes a repeat harmless. Only the reason and file paths are written, never the content of a secret.
 */
export async function recordBlockSafe(store: Pick<TicketStore, "recordBlock">, ticket: Pick<TicketRun, "id">, userId: string, result: TestsResult): Promise<void> {
  if (!result.block_reason || typeof result.pr_number !== "number") return
  try {
    await store.recordBlock({ user_id: userId, ticket_run_id: ticket.id, head_sha: result.head_sha, pr_number: result.pr_number, reason: result.block_reason, paths: result.block_detail?.paths ?? [] })
  } catch (error) {
    if (await logUnlessUserGone(error, userId, "block")) return
    logError("block record failed", error, "tickets")
  }
}
