import { describe, expect, it, vi } from "vitest"
import { safeDetail } from "@/lib/tickets/errors"
import { createAppBotResolver } from "@/lib/tickets/kai-bot"

function lookup(over: { installation?: (route: string, params: unknown) => unknown } = {}) {
  const app = vi.fn(async () => ({ data: { slug: "reactantlab-dev-bot" } }))
  const installation = vi.fn(async (route: string, params: unknown) => ({ data: (over.installation?.(route, params) ?? { id: 321 }) as { id: number } }))
  return {
    app,
    installation,
    deps: {
      getApp: async () => ({ request: app }),
      getInstallation: async () => ({ request: installation }) as never,
    },
  }
}

describe("app bot lookup", () => {
  it("GET /app goes through the App client, GET /users/{username} through the installation client", async () => {
    const l = lookup()
    const bot = await createAppBotResolver(l.deps)()
    expect(bot).toEqual({ id: 321, slug: "reactantlab-dev-bot" })
    expect(l.app).toHaveBeenCalledWith("GET /app")
    expect(l.installation).toHaveBeenCalledTimes(1)
    expect(l.installation).toHaveBeenCalledWith("GET /users/{username}", { username: "reactantlab-dev-bot[bot]" })
  })

  it("is read once per process; a failed read is not kept", async () => {
    const l = lookup()
    const resolve = createAppBotResolver(l.deps)
    await resolve()
    await resolve()
    expect(l.app).toHaveBeenCalledTimes(1)
    expect(l.installation).toHaveBeenCalledTimes(1)

    let fail = true
    const l2 = lookup({ installation: () => { if (fail) throw new Error("down"); return { id: 5 } } })
    const resolve2 = createAppBotResolver(l2.deps)
    await expect(resolve2()).rejects.toThrow("down")
    fail = false
    expect(await resolve2()).toEqual({ id: 5, slug: "reactantlab-dev-bot" })
  })
})

describe("safeDetail", () => {
  it("keeps the name and the message, cuts URLs, tokens and long text", () => {
    expect(safeDetail(Object.assign(new Error("Not Found - https://docs.github.com/rest/x?a=b"), { name: "HttpError" }))).toBe('name=HttpError message="Not Found - <url>"')
    expect(safeDetail(new Error("x ".repeat(300))).length).toBeLessThan(260)
    expect(safeDetail("plain")).toBe("name=string")
    expect(safeDetail(new Error("jwt eyJhbGciOi.eyJpc3MiOi.sig end"))).not.toContain("eyJ")
  })

  it("cuts GitHub tokens, Bearer values and URLs with credentials", () => {
    const out = safeDetail(
      new Error("a ghs_AbC123 b ghp_XyZ789 c github_pat_11AA_bb d Bearer sekret123 e https://user:pass@github.com/x f"),
    )
    expect(out).not.toMatch(/ghs_|ghp_|github_pat_|sekret|user:pass|pass@/)
  })
  it("cuts a bare token that is not behind a space-separated keyword", () => {
    expect(safeDetail(new Error("x=ghs_AbC123,y"))).not.toContain("ghs_")
  })
})

describe("safeDetail: repository names (RL-41)", () => {
  it("masks org/repo of the configured organization and sprint repository names", () => {
    vi.stubEnv("GITHUB_ORG", "reactantlab-dev")
    try {
      expect(safeDetail(new Error('Repository "reactantlab-dev/anything" not found'))).toBe('name=Error message="Repository "<repo>" not found"')
      expect(safeDetail(new Error("x other/slotly-octo-cat y"))).toBe('name=Error message="x <repo> y"')
      expect(safeDetail(new Error("no org/p1-login here"))).not.toContain("p1-login")
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("keeps ordinary a/b text and the existing masks", () => {
    vi.stubEnv("GITHUB_ORG", "reactantlab-dev")
    try {
      expect(safeDetail(new Error("read src/app failed 3/4"))).toBe('name=Error message="read src/app failed 3/4"')
      expect(safeDetail(new Error("see https://github.com/reactantlab-dev/x and Bearer abc"))).toBe('name=Error message="see <url> and Bearer <redacted>"')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("masks the organization in any case, with a .git suffix, and falls back to the sprint mask without GITHUB_ORG", () => {
    vi.stubEnv("GITHUB_ORG", "ReactantLab-Dev")
    try {
      expect(safeDetail(new Error("x reactantlab-dev/anything y"))).toBe('name=Error message="x <repo> y"')
      expect(safeDetail(new Error("x reactantlab-dev/anything.git y"))).toBe('name=Error message="x <repo> y"')
      vi.stubEnv("GITHUB_ORG", "")
      expect(safeDetail(new Error("x some-org/slotly-octo-cat y"))).toBe('name=Error message="x <repo> y"')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("cuts a very long text before the masks run (fast) and still masks tokens, URLs and JWTs", () => {
    const started = Date.now()
    safeDetail(new Error("a.".repeat(100_000)))
    expect(Date.now() - started).toBeLessThan(500)
    const out = safeDetail(new Error("https://x.test/a?t=1 ghs_abc123 eyJhbGciOi.eyJpc3MiOi.sig Bearer zzz"))
    expect(out).toBe('name=Error message="<url> <redacted> <redacted> Bearer <redacted>"')
  })
})
