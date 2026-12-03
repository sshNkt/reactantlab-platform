"use server"

import { redirect } from "next/navigation"
import { deleteAccount } from "@/lib/account/delete-account"
import { createDeleteDeps } from "@/lib/account/server"
import { createClient } from "@/lib/supabase/server"
import { errorLine } from "@/lib/tickets/errors"

export type RetryDeletionState = { status: "idle" } | { status: "error" }

/**
 * "Try again" on the unfinished-deletion screen: no login is asked (the confirmation was given before); the server requires the mark.
 * No session any more (the cron finished it, another tab) -> /login, not an error.
 */
export async function retryDeletionAction(): Promise<RetryDeletionState> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  let outcome: "deleted" | "alive" | "error"
  try {
    const result = await deleteAccount(user.id, {}, createDeleteDeps({ withSession: true }))
    // mismatch: no mark any more (cannot happen for a gated user) - the user is simply alive.
    outcome = result.status === "deleted" ? "deleted" : result.status === "mismatch" ? "alive" : "error"
  } catch (error) {
    console.error(errorLine("retry deletion failed", error, "app"))
    outcome = "error"
  }
  if (outcome === "deleted") redirect("/login?deleted=1")
  if (outcome === "alive") redirect("/app")
  return { status: "error" }
}
