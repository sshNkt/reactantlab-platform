"use server"

import { getLiveSessionUserId } from "@/lib/account/gate"
import { markStandupsRead } from "@/lib/standup/store"
import { errorLine } from "@/lib/tickets/errors"

/** The Standup screen was opened: the user's unread standups get `read_at`, once. No input; the user comes from the session. */
export async function markStandupReadAction(): Promise<void> {
  const userId = await getLiveSessionUserId()
  if (!userId) return
  try {
    await markStandupsRead(userId)
  } catch (error) {
    console.error(errorLine("mark standup read failed", error))
  }
}
