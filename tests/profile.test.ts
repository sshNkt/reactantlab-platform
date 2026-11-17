import { describe, expect, it } from "vitest"
import type { User } from "@supabase/supabase-js"
import { parseGithubProfile } from "@/lib/auth/profile"

const make = (data: Record<string, unknown>, email: string | undefined = "a@b.co") =>
  ({
    id: "uid",
    email,
    user_metadata: {},
    identities: [{ provider: "github", id: "7", identity_data: data }],
  }) as unknown as User

describe("parseGithubProfile", () => {
  it("parses a valid profile", () => {
    expect(parseGithubProfile(make({ provider_id: "7", user_name: "octo", avatar_url: "https://x.test/a.png" }))).toEqual({
      id: "uid",
      github_id: 7,
      github_login: "octo",
      email: "a@b.co",
      avatar_url: "https://x.test/a.png",
    })
  })

  it.each([
    [{ provider_id: "0", user_name: "o" }],
    [{ provider_id: "-5", user_name: "o" }],
    [{ provider_id: "1.5", user_name: "o" }],
    [{ provider_id: "abc", user_name: "o" }],
    [{ provider_id: "7", user_name: "  " }],
    [{ provider_id: "7" }],
  ])("rejects invalid data %j", (data) => {
    expect(parseGithubProfile(make(data))).toBeNull()
  })

  it("nulls bad email and non-https avatar", () => {
    const p = parseGithubProfile(make({ provider_id: "7", user_name: "o", avatar_url: "http://x.test/a" }, "nope"))
    expect(p).toMatchObject({ email: null, avatar_url: null })
  })

  it("rejects users without a github identity", () => {
    const u = { id: "u", user_metadata: {}, identities: [] } as unknown as User
    expect(parseGithubProfile(u)).toBeNull()
  })

  it("returns null when only user_metadata carries GitHub data (no github identity)", () => {
    const u = {
      id: "u",
      email: "a@b.co",
      user_metadata: { provider_id: "7", user_name: "octo" },
      identities: [{ provider: "google", id: "7", identity_data: { provider_id: "7", user_name: "octo" } }],
    } as unknown as User
    expect(parseGithubProfile(u)).toBeNull()
  })

  it("does not let user_metadata override or fill values from identity_data", () => {
    const u = {
      id: "u",
      email: "a@b.co",
      user_metadata: { provider_id: "999", user_name: "spoof", avatar_url: "https://evil.test/a.png" },
      identities: [{ provider: "github", id: "7", identity_data: { provider_id: "7", user_name: "octo" } }],
    } as unknown as User
    expect(parseGithubProfile(u)).toMatchObject({ github_id: 7, github_login: "octo", avatar_url: null })
  })
})
