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
 * The row is matched by github_id, not by login. A new user is created by the database function beta_claim_signup (RL-18):
 * `active` only if an unused invitation of the login exists, otherwise `waiting` (the column default). An existing user only
 * gets login, avatar and updated_at refreshed: access_status and every other column are untouched. Invalid values are skipped,
 * and a failed refresh is logged (error code only, no personal data) and does not block the sign-in; only a failed creation does.
 * Supabase JS: select/update/rpc https://supabase.com/docs/reference/javascript/select
 * https://supabase.com/docs/reference/javascript/update https://supabase.com/docs/reference/javascript/rpc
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
    // One transaction in the database (RL-18): insert the user; only if this call inserted it, take the invitation of the login;
    // only then `active`. The server never writes access_status itself. The login and the contact are not logged.
    const { data, error } = await db.rpc("beta_claim_signup", {
      p_id: profile.id,
      p_github_id: profile.github_id,
      p_login: profile.github_login,
      p_email: profile.email,
      p_avatar_url: profile.avatar_url,
    })
    if (error) {
      console.error("sync profile: user create failed", error.code)
      return "failed"
    }
    const result = data as { created?: unknown; access_status?: unknown } | null
    // Only the fact and the resulting status: no login, no contact. `created: false` = a parallel sign-in created the row first.
    if (result?.created === true) console.info("sync profile: new user created", result.access_status === "active" ? "active" : "waiting")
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
