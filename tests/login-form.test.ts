import { beforeEach, describe, expect, it, vi } from "vitest"

// B4: with a session cookie auth.getUser() reads Date.now(); Next flags that unless the request time was awaited first.
const order: string[] = []
const user = vi.hoisted(() => ({ value: null as { id: string } | null }))
vi.mock("next/server", () => ({ connection: async () => void order.push("connection") }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    order.push(`redirect:${to}`)
    throw new Error("NEXT_REDIRECT")
  },
}))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    order.push("createClient")
    return { auth: { getUser: async () => (order.push("getUser"), { data: { user: user.value } }) } }
  },
}))
vi.mock("@/app/auth/actions", () => ({ signInWithGitHub: () => undefined }))

import { LoginForm } from "@/app/login/login-form"

beforeEach(() => {
  order.length = 0
  user.value = null
})

describe("LoginForm", () => {
  it("awaits connection() before the session client is created and read", async () => {
    await LoginForm()
    expect(order).toEqual(["connection", "createClient", "getUser"])
  })
  it("sends a signed-in user to /app", async () => {
    user.value = { id: "u" }
    await expect(LoginForm()).rejects.toThrow("NEXT_REDIRECT")
    expect(order).toEqual(["connection", "createClient", "getUser", "redirect:/app"])
  })
})
