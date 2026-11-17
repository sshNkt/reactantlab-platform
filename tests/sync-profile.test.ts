import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { syncProfile } from "@/lib/auth/sync-profile"
import type { GithubProfile } from "@/lib/auth/profile"

const maybeSingle = vi.fn()
const upsert = vi.fn()
const updateEq = vi.fn()
const update = vi.fn(() => ({ eq: updateEq }))
const selectEq = vi.fn(() => ({ maybeSingle }))
const db = { from: () => ({ select: () => ({ eq: selectEq }), upsert, update }) } as unknown as SupabaseClient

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
  maybeSingle.mockResolvedValue({ data: { id: "u1" }, error: null })
  upsert.mockResolvedValue({ error: null })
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
    expect(upsert).not.toHaveBeenCalled()
  })

  it("creates a new user without access_status", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await syncProfile(db, profile)).toBe("ok")
    const [row] = upsert.mock.calls[0]
    expect(row).toMatchObject({ id: "u1", github_id: 42, github_login: "octo-new" })
    expect(row).not.toHaveProperty("access_status")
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
    expect(upsert).not.toHaveBeenCalled()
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
