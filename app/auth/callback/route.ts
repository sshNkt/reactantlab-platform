import { NextResponse, type NextRequest } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { parseGithubProfile } from "@/lib/auth/profile"
import { syncProfile } from "@/lib/auth/sync-profile"

function loginError(origin: string, code: string) {
  return NextResponse.redirect(new URL(`/login?error=${code}`, origin))
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get("code")

  if (!code) return loginError(origin, "auth")

  const supabase = await createClient()
  const { data, error } = await supabase.auth.exchangeCodeForSession(code)
  if (error || !data.user) {
    console.error("auth callback: code exchange failed", error?.code ?? error?.name)
    return loginError(origin, "auth")
  }

  const profile = parseGithubProfile(data.user)
  if (!profile) {
    console.error("auth callback: invalid GitHub profile data")
    await supabase.auth.signOut()
    return loginError(origin, "profile")
  }

  // Creates the row on first sign-in and refreshes login/avatar on every later one (see syncProfile).
  if ((await syncProfile(createAdminClient(), profile)) === "failed") {
    await supabase.auth.signOut()
    return loginError(origin, "profile")
  }

  return NextResponse.redirect(new URL("/app", origin))
}
