import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

const st = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, result: { status: "deleted" } as { status: string }, redirected: "" }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: st.user } }) } }) }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    st.redirected = to
    throw new Error("NEXT_REDIRECT")
  },
}))
const deleteAccount = vi.hoisted(() => vi.fn())
vi.mock("@/lib/account/delete-account", () => ({ deleteAccount }))
vi.mock("@/lib/account/server", () => ({ createDeleteDeps: () => ({}) }))

import { syncProfile } from "@/lib/auth/sync-profile"

const form = (login: string | null) => {
  const f = new FormData()
  if (login !== null) f.set("login", login)
  return f
}

beforeEach(() => {
  vi.clearAllMocks()
  st.user = { id: "u1" }
  st.redirected = ""
  deleteAccount.mockImplementation(async () => st.result)
})

describe("deleteAccountAction", () => {
  it("empty input is a mismatch before anything runs", async () => {
    const { deleteAccountAction } = await import("@/app/app/settings/actions")
    expect(await deleteAccountAction({ status: "idle" }, form(""))).toEqual({ status: "mismatch" })
    expect(await deleteAccountAction({ status: "idle" }, form(null))).toEqual({ status: "mismatch" })
    expect(deleteAccount).not.toHaveBeenCalled()
  })
  it("no session goes to /login", async () => {
    st.user = null
    const { deleteAccountAction } = await import("@/app/app/settings/actions")
    await expect(deleteAccountAction({ status: "idle" }, form("x"))).rejects.toThrow("NEXT_REDIRECT")
    expect(st.redirected).toBe("/login")
  })
  it("deleted goes to /login with the notice; the user id comes from the session", async () => {
    const { deleteAccountAction } = await import("@/app/app/settings/actions")
    st.result = { status: "deleted" }
    await expect(deleteAccountAction({ status: "idle" }, form("octo"))).rejects.toThrow("NEXT_REDIRECT")
    expect(st.redirected).toBe("/login?deleted=1")
    expect(deleteAccount).toHaveBeenCalledWith("u1", { confirmLogin: "octo" }, expect.anything())
  })
  it("mismatch is shown in the dialog", async () => {
    const { deleteAccountAction } = await import("@/app/app/settings/actions")
    st.result = { status: "mismatch" }
    expect(await deleteAccountAction({ status: "idle" }, form("octo"))).toEqual({ status: "mismatch" })
  })
  it.each(["pending", "failed"])("%s: the mark stands, so the user goes to /deleting", async (name) => {
    const { deleteAccountAction } = await import("@/app/app/settings/actions")
    st.result = { status: name }
    await expect(deleteAccountAction({ status: "idle" }, form("octo"))).rejects.toThrow("NEXT_REDIRECT")
    expect(st.redirected).toBe("/deleting")
  })
})

describe("retryDeletionAction", () => {
  it("no session (the cron finished, another tab): /login, not an error", async () => {
    st.user = null
    const { retryDeletionAction } = await import("@/app/deleting/actions")
    await expect(retryDeletionAction()).rejects.toThrow("NEXT_REDIRECT")
    expect(st.redirected).toBe("/login")
  })
  it("asks for no login and redirects when deleted; failure stays on the screen", async () => {
    const { retryDeletionAction } = await import("@/app/deleting/actions")
    st.result = { status: "failed" }
    expect(await retryDeletionAction()).toEqual({ status: "error" })
    expect(deleteAccount).toHaveBeenCalledWith("u1", {}, expect.anything())
    st.result = { status: "deleted" }
    await expect(retryDeletionAction()).rejects.toThrow("NEXT_REDIRECT")
    expect(st.redirected).toBe("/login?deleted=1")
  })
})

describe("login notice", () => {
  const src = readFileSync(join(process.cwd(), "app/login/page.tsx"), "utf8")
  it("the parameter only switches on the fixed text (whitelist, nothing from the URL is printed)", () => {
    expect(src).toContain('deleted !== "1"')
    expect(src).toContain("dashboardCopy.login.deleted")
  })
})

describe("syncProfile and the deletion mark", () => {
  it("sign-in again never touches the mark; a deleted user gets a new row with the default access", async () => {
    const update = vi.fn(() => ({ eq: async () => ({ error: null }) }))
    const rpc = vi.fn(async () => ({ data: { created: true, access_status: "waiting" }, error: null }))
    let existing: { id: string } | null = { id: "u1" }
    const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: existing, error: null }) }) }), update }), rpc } as unknown as SupabaseClient
    const profile = { id: "u1", github_id: 42, github_login: "octo", email: null, avatar_url: null }
    await syncProfile(db, profile)
    const changes = (update.mock.calls[0] as unknown as [Record<string, unknown>])[0]
    expect(Object.keys(changes)).not.toContain("deletion_started_at")
    existing = null
    await syncProfile(db, { ...profile, id: "u2" })
    // The new row comes from the capture function: the app sends no access_status and no deletion mark.
    const [name, args] = rpc.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(name).toBe("beta_claim_signup")
    expect(Object.keys(args).sort()).toEqual(["p_avatar_url", "p_email", "p_github_id", "p_id", "p_login"])
  })
})
