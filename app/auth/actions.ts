"use server"

import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { getSiteUrl } from "@/lib/supabase/env.server"

// Identity and email only (GitHub's default scopes); no repo scopes.
const GITHUB_SCOPES = "read:user user:email"

export async function signInWithGitHub() {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "github",
    options: {
      redirectTo: `${getSiteUrl()}/auth/callback`,
      scopes: GITHUB_SCOPES,
      skipBrowserRedirect: true,
    },
  })
  if (error || !data.url) {
    console.error("sign in: OAuth start failed", error?.code ?? error?.name)
    redirect("/login?error=auth")
  }
  redirect(data.url)
}

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect("/login")
}
