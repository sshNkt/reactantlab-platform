import { beforeEach, describe, expect, it, vi } from "vitest"

const getUser = vi.fn()
const signOut = vi.fn(async () => ({ error: null }))
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser, signOut } }),
}))

import { NextRequest } from "next/server"
import { proxy, config } from "@/proxy"

const req = (path: string) => new NextRequest(`http://localhost:3000${path}`)

beforeEach(() => {
  vi.clearAllMocks()
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test"
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-key"
})

describe("proxy", () => {
  it.each(["/app", "/app/tickets"])("redirects anonymous %s to /login", async (path) => {
    getUser.mockResolvedValue({ data: { user: null } })
    const res = await proxy(req(path))
    expect(res.status).toBe(307)
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
  })

  it("lets a signed-in user through", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u" } } })
    const res = await proxy(req("/app"))
    expect(res.headers.get("location")).toBeNull()
    expect(res.headers.get("x-middleware-next")).toBe("1")
  })

  it("refreshes the session on /login without redirecting anonymous users", async () => {
    getUser.mockResolvedValue({ data: { user: null } })
    const res = await proxy(req("/login"))
    expect(getUser).toHaveBeenCalled()
    expect(res.headers.get("location")).toBeNull()
  })

  it.each(["/", "/application"])("does not touch %s", async (path) => {
    const res = await proxy(req(path))
    expect(getUser).not.toHaveBeenCalled()
    expect(res.headers.get("location")).toBeNull()
  })

  it("B4: the cookie of a user that no longer exists is cleared (signOut local), a plain anonymous visit does not call it", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { code: "user_not_found", status: 403 } })
    const res = await proxy(req("/login"))
    expect(signOut).toHaveBeenCalledWith({ scope: "local" })
    expect(res.headers.get("location")).toBeNull()
    signOut.mockClear()
    getUser.mockResolvedValue({ data: { user: null }, error: { code: "session_not_found", status: 401 } })
    await proxy(req("/login"))
    getUser.mockResolvedValue({ data: { user: { id: "u" } }, error: null })
    await proxy(req("/app"))
    expect(signOut).not.toHaveBeenCalled()
  })

  it("B4: a deleted user on /app is cleared and sent to /login", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { code: "user_not_found", status: 403 } })
    const res = await proxy(req("/app"))
    expect(signOut).toHaveBeenCalledWith({ scope: "local" })
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
  })

  it("B4: an exception from signOut does not give a 500; the request goes on and only a label and a code are logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    signOut.mockRejectedValueOnce(new Error("boom user@example.com"))
    getUser.mockResolvedValue({ data: { user: null }, error: { code: "user_not_found", status: 403 } })
    const res = await proxy(req("/app"))
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[proxy\] stale session cleanup failed unknown$/)
    expect(JSON.stringify(warn.mock.calls)).not.toContain("boom")
    warn.mockRestore()
  })

  it("B4: an exception with a status is logged as auth_http, never as github, without the text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    signOut.mockRejectedValueOnce(Object.assign(new Error("boom user@example.com"), { status: 403 }))
    getUser.mockResolvedValue({ data: { user: null }, error: { code: "user_not_found", status: 403 } })
    await proxy(req("/app"))
    expect(warn.mock.calls).toEqual([["[proxy] stale session cleanup failed auth_http status=403"]])
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/github|boom|example/)
    warn.mockRestore()
  })

  it("matches only /app routes and the deleting screen", () => {
    expect(config.matcher).toEqual(["/login", "/app", "/app/:path*", "/deleting"])
  })
})
