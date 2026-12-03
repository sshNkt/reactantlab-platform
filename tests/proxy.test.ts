import { beforeEach, describe, expect, it, vi } from "vitest"

const getUser = vi.fn()
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser } }),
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

  it("matches only /app routes and the deleting screen", () => {
    expect(config.matcher).toEqual(["/login", "/app", "/app/:path*", "/deleting"])
  })
})
