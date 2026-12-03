import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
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
  } = await supabase.auth.getUser()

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
