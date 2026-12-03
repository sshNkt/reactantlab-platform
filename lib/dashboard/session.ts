import "server-only"
import { cache } from "react"
import { redirect } from "next/navigation"
import { connection } from "next/server"
import { createClient } from "@/lib/supabase/server"

export type DashboardSession = {
  userId: string
  githubId: number
  login: string
  email: string | null
  avatarUrl: string | null
  accessStatus: string
}

/**
 * Signed-in user and profile, loaded once per request (React cache) for the layout and every page.
 * Re-checks the session: the proxy is only an optimistic check.
 */
export const getDashboardSession = cache(async (): Promise<DashboardSession> => {
  // Request time before anything reads the clock: supabase-js checks token expiry with Date.now(), which Next flags
  // ("blocking-prerender-current-time") when it runs during the prefetch prerender.
  await connection()
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  // RLS limits this to the signed-in user's own row.
  const { data: profile } = await supabase
    .from("users")
    .select("github_id, github_login, email, avatar_url, access_status, deletion_started_at")
    .eq("id", user.id)
    .maybeSingle()
  if (!profile) redirect("/login?error=profile")
  // RL-16: a deletion was confirmed and did not finish: the only screen is /deleting (outside the shell).
  if (profile.deletion_started_at !== null) redirect("/deleting")

  return {
    userId: user.id,
    githubId: Number(profile.github_id),
    login: profile.github_login,
    email: profile.email,
    avatarUrl: profile.avatar_url,
    accessStatus: profile.access_status,
  }
})
