import { logUnlessRunGone } from "@/lib/account/user-gone-server"
import { ensureStandups } from "@/lib/standup/ensure"
import type { TicketDeps } from "./deps"
import { logError } from "./errors"

/** The standup snapshot of the tickets that are available; never throws (a missing standup is repaired by the next call or the screen). */
export async function ensureStandupsSafe(deps: Pick<TicketDeps, "standups">, sprintRunId: string): Promise<void> {
  if (!deps.standups) return
  try {
    await ensureStandups(deps.standups, sprintRunId)
  } catch (error) {
    if (await logUnlessRunGone(error, sprintRunId, "standups")) return
    logError("ensure standups failed", error)
  }
}
