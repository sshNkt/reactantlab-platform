import "server-only"
import { createClient } from "@/lib/supabase/server"

/**
 * RL-16: the signed-in user of the request, only if the user is not being deleted (no `deletion_started_at`) and the row exists.
 * One helper for every server action and the status route: a user with the mark gets nothing (the deleting screen is the only way on).
 * The read goes through the user's own session (RLS: the own row only).
 * https://supabase.com/docs/reference/javascript/auth-getuser
 */
export async function getLiveSessionUserId(): Promise<string | null> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null
  const { data, error } = await supabase.from("users").select("deletion_started_at").eq("id", user.id).maybeSingle()
  if (error || !data || data.deletion_started_at !== null) return null
  return user.id
}
