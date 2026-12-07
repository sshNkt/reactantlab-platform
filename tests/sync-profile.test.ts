import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { syncProfile } from "@/lib/auth/sync-profile"
import type { GithubProfile } from "@/lib/auth/profile"

const maybeSingle = vi.fn()
const rpc = vi.fn()
const updateEq = vi.fn()
const update = vi.fn(() => ({ eq: updateEq }))
const selectEq = vi.fn(() => ({ maybeSingle }))
const db = { from: () => ({ select: () => ({ eq: selectEq }), update }), rpc } as unknown as SupabaseClient

const profile: GithubProfile = {
  id: "u1",
  github_id: 42,
  github_login: "octo-new",
  email: "a@b.co",
  avatar_url: "https://avatars.githubusercontent.com/u/42",
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "info").mockImplementation(() => {})
  maybeSingle.mockResolvedValue({ data: { id: "u1" }, error: null })
  rpc.mockResolvedValue({ data: { created: true, access_status: "waiting" }, error: null })
  updateEq.mockResolvedValue({ error: null })
})

describe("syncProfile", () => {
  it("updates login and avatar of an existing user, matched by github_id, and nothing else", async () => {
    expect(await syncProfile(db, profile)).toBe("ok")
    expect(selectEq).toHaveBeenCalledWith("github_id", 42)
    expect(updateEq).toHaveBeenCalledWith("github_id", 42)
    const [changes] = update.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(Object.keys(changes).sort()).toEqual(["avatar_url", "github_login", "updated_at"])
    expect(changes).toMatchObject({ github_login: "octo-new", avatar_url: profile.avatar_url })
    expect(rpc).not.toHaveBeenCalled()
  })

  it("creates a new user through the capture function, without writing access_status", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await syncProfile(db, profile)).toBe("ok")
    expect(rpc).toHaveBeenCalledWith("beta_claim_signup", {
      p_id: "u1",
      p_github_id: 42,
      p_login: "octo-new",
      p_email: "a@b.co",
      p_avatar_url: profile.avatar_url,
    })
    expect(update).not.toHaveBeenCalled()
  })

  it("does not call the capture function for an existing user (the status is never touched)", async () => {
    await syncProfile(db, profile)
    expect(rpc).not.toHaveBeenCalled()
  })

  it("a parallel sign-in that created the row first is not a failure", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    rpc.mockResolvedValue({ data: { created: false, access_status: null }, error: null })
    expect(await syncProfile(db, profile)).toBe("ok")
  })

  it("fails when the capture function fails, and logs only the error code", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "octo-new leaked" } })
    expect(await syncProfile(db, profile)).toBe("failed")
    expect(console.error).toHaveBeenCalledWith("sync profile: user create failed", "XX000")
  })

  it("logs the fact and the status of a new user, never the login", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    rpc.mockResolvedValue({ data: { created: true, access_status: "active" }, error: null })
    await syncProfile(db, profile)
    expect(console.info).toHaveBeenCalledWith("sync profile: new user created", "active")
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain("octo-new")
  })

  it("skips an invalid login and keeps a missing avatar out of the update", async () => {
    await syncProfile(db, { ...profile, github_login: "bad login!", avatar_url: null })
    expect(update).not.toHaveBeenCalled()
  })

  it("writes only the valid part when the login is invalid but the avatar is fine", async () => {
    await syncProfile(db, { ...profile, github_login: "-bad" })
    const [changes] = update.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(changes).not.toHaveProperty("github_login")
    expect(changes).toHaveProperty("avatar_url")
  })

  it("does not create a user with an invalid login", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await syncProfile(db, { ...profile, github_login: "a b" })).toBe("failed")
    expect(rpc).not.toHaveBeenCalled()
  })

  it("does not break the sign-in when the refresh fails", async () => {
    updateEq.mockResolvedValue({ error: { code: "23505" } })
    expect(await syncProfile(db, profile)).toBe("ok")
  })

  it("refuses a github_id owned by another auth user", async () => {
    maybeSingle.mockResolvedValue({ data: { id: "other" }, error: null })
    expect(await syncProfile(db, profile)).toBe("failed")
    expect(update).not.toHaveBeenCalled()
  })
})
