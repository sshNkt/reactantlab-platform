import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { errorLine } from "@/lib/tickets/errors"
import { getPublicEnv } from "./env"

export const LOGIN_PATH = "/login"
/** RL-16: the screen of an unfinished deletion (outside the dashboard shell, but needs the session like /app). */
export const DELETING_PATH = "/deleting"

export function isProtectedPath(pathname: string) {
  return pathname === "/app" || pathname.startsWith("/app/") || pathname === DELETING_PATH
}

export function isSessionPath(pathname: string) {
  return isProtectedPath(pathname) || pathname === LOGIN_PATH
}

const authStatusOf = (e: unknown): number | undefined => {
  const n = typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : NaN
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined
}

/** `[proxy] <where> auth_http status=<n>` for an error with an HTTP status (Supabase Auth, not GitHub: errorLine would say github_http); otherwise the safe code of errorLine. Never the error text. */
function authErrorLine(where: string, e: unknown): string {
  const status = authStatusOf(e)
  return status === undefined ? errorLine(where, e, "proxy") : `[proxy] ${where} auth_http status=${status}`
}

// Refreshes the session cookies on /login and /app/*; redirects anonymous visitors away from /app/* only.
// (A signed-in user on /login is redirected to /app by the page itself.)
export async function updateSession(request: NextRequest) {
  if (!isSessionPath(request.nextUrl.pathname)) {
    return NextResponse.next({ request })
  }

  let response = NextResponse.next({ request })
  const { url, publishableKey } = getPublicEnv()

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        )
        Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value))
      },
    },
  })

  // getUser() validates the token with the Auth server; getSession() would trust the cookie.
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  // RL-16: the user of the cookie no longer exists (the account was deleted, for example by the cron while the browser was away). The Auth
  // server answers 403 `user_not_found` and auth-js keeps the cookies, so every visit would work with a stale session. Clear them here: the
  // proxy is where cookies can be written (setAll above puts the cleared cookies on the response and on the request the page sees).
  // auth-js signOut with the current token calls POST /logout?scope=local; 401/403/404 are ignored and the session is removed. On a network
  // error it returns an error and keeps the cookies: harmless, the next request tries again. https://supabase.com/docs/reference/javascript/auth-signout
  if (!user && error && (error as { code?: string }).code === "user_not_found") {
    // auth-js reports failures as `{ error }`, but if it ever throws, the proxy must not answer 500: the cookies stay and the next request
    // tries again. Log a label and the safe error code only (no error text, no user data).
    try {
      await supabase.auth.signOut({ scope: "local" })
    } catch (e) {
      console.warn(authErrorLine("stale session cleanup failed", e))
    }
  }

  if (!user && isProtectedPath(request.nextUrl.pathname)) {
    const redirect = NextResponse.redirect(new URL(LOGIN_PATH, request.url))
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c))
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === "cache-control") redirect.headers.set(key, value)
    })
    return redirect
  }

  return response
}
