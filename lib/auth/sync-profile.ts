import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { GithubProfile } from "./profile"

// GitHub usernames: alphanumerics and single hyphens, up to 39 characters, no leading hyphen.
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

export function isValidGithubLogin(value: string): boolean {
  return GITHUB_LOGIN.test(value)
}

export type SyncResult = "ok" | "failed"

/**
 * Runs on every sign-in with the secret-key client (server only).
 * The row is matched by github_id, not by login. A new user gets a full row (access_status keeps the column
 * default). An existing user only gets login, avatar and updated_at refreshed: access_status and every other
 * column are untouched. Invalid values are skipped, and a failed refresh is logged (error code only, no personal
 * data) and does not block the sign-in; only a failed creation does.
 * Supabase JS: select/update/upsert https://supabase.com/docs/reference/javascript/select
 * https://supabase.com/docs/reference/javascript/update https://supabase.com/docs/reference/javascript/upsert
 */
export async function syncProfile(db: SupabaseClient, profile: GithubProfile): Promise<SyncResult> {
  const { data: existing, error: lookupError } = await db
    .from("users")
    .select("id")
    .eq("github_id", profile.github_id)
    .maybeSingle()
  if (lookupError) {
    console.error("sync profile: lookup failed", lookupError.code)
    return "failed"
  }

  if (!existing) {
    if (!isValidGithubLogin(profile.github_login)) {
      console.error("sync profile: invalid login format, user not created")
      return "failed"
    }
    const { error } = await db.from("users").upsert(
      {
        id: profile.id,
        github_id: profile.github_id,
        github_login: profile.github_login,
        email: profile.email,
        avatar_url: profile.avatar_url,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" },
    )
    if (error) {
      console.error("sync profile: user create failed", error.code)
      return "failed"
    }
    return "ok"
  }

  if (existing.id !== profile.id) {
    // The same GitHub account under another auth id. After a finished deletion the row is gone (RL-16), so this is not that case.
    console.error("sync profile: github_id belongs to another auth user")
    return "failed"
  }

  const changes: Record<string, string> = {}
  if (isValidGithubLogin(profile.github_login)) changes.github_login = profile.github_login
  else console.error("sync profile: invalid login format, login not updated")
  // profile.avatar_url is already https-only or null; null keeps the stored avatar.
  if (profile.avatar_url) changes.avatar_url = profile.avatar_url
  if (Object.keys(changes).length === 0) return "ok"

  const { error } = await db
    .from("users")
    .update({ ...changes, updated_at: new Date().toISOString() })
    .eq("github_id", profile.github_id)
  if (error) console.error("sync profile: refresh failed, sign-in continues", error.code)
  return "ok"
}
