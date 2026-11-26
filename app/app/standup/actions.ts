"use server"

import { createClient } from "@/lib/supabase/server"
import { markStandupsRead } from "@/lib/standup/store"
import { errorLine } from "@/lib/tickets/errors"

/** The Standup screen was opened: the user's unread standups get `read_at`, once. No input; the user comes from the session. */
export async function markStandupReadAction(): Promise<void> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return
  try {
    await markStandupsRead(user.id)
  } catch (error) {
    console.error(errorLine("mark standup read failed", error))
  }
}
