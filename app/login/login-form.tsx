import { redirect } from "next/navigation"
import { connection } from "next/server"
import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/server"
import { signInWithGitHub } from "@/app/auth/actions"

/**
 * The sign-in button; a signed-in user goes on to /app.
 * `await connection()` comes first: with a session cookie present, `auth.getUser()` reads the clock (auth-js `__loadSession`:
 * `expires_at * 1000 - Date.now()`), and with Cache Components Next flags `Date.now()` during the prerender / dev validation as
 * "blocking-prerender-current-time". Deferring to request time is the documented fix, the same as in `lib/dashboard/session.ts`:
 * https://nextjs.org/docs/app/getting-started/caching#random-values-and-timestamps (node_modules/next/dist/docs/01-app/01-getting-started/08-caching.md)
 * https://nextjs.org/docs/app/api-reference/functions/connection
 * Without a cookie `getUser()` returns before reading the clock, which is why the build and a signed-out visit never showed it.
 */
export async function LoginForm() {
  await connection()
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (user) redirect("/app")

  return (
    <form action={signInWithGitHub}>
      <Button type="submit">Sign in with GitHub</Button>
    </form>
  )
}
