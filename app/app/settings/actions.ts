"use server"

import { redirect } from "next/navigation"
import { deleteAccount } from "@/lib/account/delete-account"
import { createDeleteDeps } from "@/lib/account/server"
import { createClient } from "@/lib/supabase/server"
import { errorLine } from "@/lib/tickets/errors"

export type DeleteAccountState = { status: "idle" } | { status: "mismatch" } | { status: "error" }

/**
 * RL-16: "Delete account". The user comes from the session; the typed login is checked again on the server (the button state in the
 * browser is only a convenience). Not gated by the deletion mark: a repeat after a failure must work. Deleted -> /login with the notice.
 * redirect() throws, so it stays outside try/catch. https://nextjs.org/docs/app/api-reference/functions/redirect
 */
export async function deleteAccountAction(_prev: DeleteAccountState, formData: FormData): Promise<DeleteAccountState> {
  const typed = formData.get("login")
  if (typeof typed !== "string" || typed.trim() === "" || typed.length > 100) return { status: "mismatch" }
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  let status: "deleted" | "mismatch" | "error"
  try {
    const result = await deleteAccount(user.id, { confirmLogin: typed }, createDeleteDeps({ withSession: true }))
    status = result.status === "deleted" ? "deleted" : result.status === "mismatch" ? "mismatch" : "error"
  } catch (error) {
    console.error(errorLine("delete account setup failed", error, "app"))
    status = "error"
  }
  if (status === "deleted") redirect("/login?deleted=1")
  return { status }
}
