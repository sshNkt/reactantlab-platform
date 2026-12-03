import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { isUserGone, looksLikeUserGone, userGoneQuietly } from "./user-gone"

/** `userGoneQuietly` with the database check of the app. Never throws. */
export async function logUnlessUserGone(error: unknown, userId: string | null | undefined, where: string): Promise<boolean> {
  try {
    return await userGoneQuietly(error, userId, where, (id) => isUserGone(createAdminClient(), id))
  } catch {
    return false
  }
}

/** Same as `logUnlessUserGone` when only the sprint run is known (standups): a missing run, or a run of a gone user, is "user gone". Never throws. */
export async function logUnlessRunGone(error: unknown, sprintRunId: string, where: string): Promise<boolean> {
  try {
    if (!looksLikeUserGone(error)) return false
    const db = createAdminClient()
    const { data, error: readError } = await db.from("sprint_runs").select("user_id").eq("id", sprintRunId).maybeSingle()
    if (readError) return false
    if (!data) {
      // The run row is gone (cascade of the deleted user).
      console.info(`[account] user gone, skipped at=${where}`)
      return true
    }
    return await logUnlessUserGone(error, data.user_id as string, where)
  } catch {
    return false
  }
}
