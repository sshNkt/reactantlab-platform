import type { SupabaseClient } from "@supabase/supabase-js"
import { DbError } from "@/lib/tickets/errors"
import { isArchivedForbidden } from "./repo-access"

/** Postgres foreign_key_violation: the user row a write pointed at is gone (https://www.postgresql.org/docs/current/errcodes-appendix.html). */
const FOREIGN_KEY_VIOLATION = "23503"
/** PostgREST "no rows for a single-row request" (https://postgrest.org/en/stable/references/errors.html). */
const NO_ROW = "PGRST116"

/** Database error codes that can mean "the user was deleted meanwhile". Only a hint: `isUserGone` decides. */
export function looksLikeUserGone(error: unknown): boolean {
  // 403 of GitHub on an archived repository (not the rate limit): the repository was archived by the deletion.
  if (isArchivedForbidden(error)) return true
  if (!(error instanceof DbError)) return false
  return error.code === FOREIGN_KEY_VIOLATION || error.code === NO_ROW || error.code === "not_found"
}

/**
 * RL-16: the user row is missing, or the deletion mark is set. Called only on an error / empty-result path. A failed read counts as
 * "not gone" (the old handling of the error stays).
 * https://supabase.com/docs/reference/javascript/select
 */
export async function isUserGone(db: Pick<SupabaseClient, "from">, userId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("users").select("id, deletion_started_at").eq("id", userId).maybeSingle()
    if (error) return false
    return !data || data.deletion_started_at !== null
  } catch {
    return false
  }
}

/**
 * For the catch sites of background work: true (and one info line, no data) when the error is a "user gone" one and the user really is
 * gone. A live user's foreign key error (for example an unknown persona) is not swallowed: the caller logs it as before.
 */
export async function userGoneQuietly(
  error: unknown,
  userId: string | null | undefined,
  where: string,
  check: (userId: string) => Promise<boolean>,
): Promise<boolean> {
  if (!userId || !looksLikeUserGone(error)) return false
  if (!(await check(userId))) return false
  console.info(`[account] user gone, skipped at=${where}`)
  return true
}
