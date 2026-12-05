import { beforeEach, describe, expect, it, vi } from "vitest"

const exchange = vi.fn()
const signOut = vi.fn()
const rpc = vi.fn()
const lookup = vi.fn()
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession: exchange, signOut } }),
}))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: lookup }) }) }),
  }),
}))

import { GET } from "@/app/auth/callback/route"
import { NextRequest } from "next/server"

const user = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "a@b.co",
  user_metadata: {},
  identities: [
    {
      provider: "github",
      id: "42",
      identity_data: { provider_id: "42", user_name: "octo", avatar_url: "https://avatars.githubusercontent.com/u/42" },
    },
  ],
}

const call = (qs: string) => GET(new NextRequest(`http://localhost:3000/auth/callback${qs}`))

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "info").mockImplementation(() => {})
  rpc.mockResolvedValue({ data: { created: true, access_status: "waiting" }, error: null })
  lookup.mockResolvedValue({ data: null, error: null })
})

describe("auth callback", () => {
  it("creates the user through the capture function (no access_status from the app) and redirects to /app", async () => {
    exchange.mockResolvedValue({ data: { user }, error: null })
    const res = await call("?code=abc")
    expect(exchange).toHaveBeenCalledWith("abc")
    expect(rpc).toHaveBeenCalledWith("beta_claim_signup", {
      p_id: user.id,
      p_github_id: 42,
      p_login: "octo",
      p_email: "a@b.co",
      p_avatar_url: "https://avatars.githubusercontent.com/u/42",
    })
    expect(new URL(res.headers.get("location")!).pathname).toBe("/app")
  })

  it("redirects to /login when the exchange fails", async () => {
    exchange.mockResolvedValue({ data: { user: null }, error: { code: "x" } })
    const res = await call("?code=abc")
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
    expect(rpc).not.toHaveBeenCalled()
  })

  it("redirects to /login without a code", async () => {
    const res = await call("")
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
  })

  it("redirects to /login and signs out when the capture function fails", async () => {
    exchange.mockResolvedValue({ data: { user }, error: null })
    rpc.mockResolvedValue({ data: null, error: { code: "23505" } })
    const res = await call("?code=abc")
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login")
    expect(signOut).toHaveBeenCalled()
  })

  it("ignores any next parameter and always redirects to /app", async () => {
    exchange.mockResolvedValue({ data: { user }, error: null })
    const res = await call(`?code=abc&next=${encodeURIComponent("https://evil.com/app")}`)
    const loc = new URL(res.headers.get("location")!)
    expect(loc.origin).toBe("http://localhost:3000")
    expect(loc.pathname).toBe("/app")
  })
})
