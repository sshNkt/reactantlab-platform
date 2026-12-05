import { generateKeyPairSync } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createGitHubApp, getInstallationClient } from "@/lib/github/client"
import { githubLog } from "@/lib/github/log"

const REQUEST = "GET /repos/org/p1-login-abc - 404 with id X in 5ms"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("githubLog", () => {
  it("prints only the status for a failed request, never the path or the repository", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    githubLog.error(REQUEST)
    const out = err.mock.calls.map((c) => c.join(" ")).join("\n")
    expect(out).toBe("[github] request failed status=404")
    expect(out).not.toMatch(/org|p1-login-abc/)
  })

  it("prints a fixed line when the format is not recognized", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    githubLog.error("something with org/p1-login-abc")
    expect(err.mock.calls).toEqual([["[github] request failed"]])
  })

  it("keeps a source label for warnings without the original text", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    githubLog.warn("[@octokit/auth-app] Retrying after 401 for org/p1-login-abc")
    githubLog.warn("deprecated: GET /repos/org/p1-login-abc")
    expect(warn.mock.calls).toEqual([["[github] warning source=auth-app"], ["[github] warning"]])
  })

  it("writes nothing at debug and info", () => {
    const spies = (["log", "info", "debug", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    githubLog.debug("request", { url: "/repos/org/p1-login-abc" })
    githubLog.info(REQUEST)
    spies.forEach((s) => expect(s).not.toHaveBeenCalled())
  })
})

describe("the real GitHub App client", () => {
  it("logs a 404 of an installation client without the path or the repository name", async () => {
    // A throwaway key made here: no real key is read.
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    })
    vi.stubEnv("GITHUB_APP_ID", "123")
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "456")
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey)
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-github-request-id": "X" } })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes("/access_tokens")) {
          return json(201, { token: "stub-token", expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {}, repository_selection: "all" })
        }
        return json(404, { message: "Not Found" })
      }),
    )
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)

    const gh = await getInstallationClient(createGitHubApp())
    await expect(gh.request("GET /repos/{owner}/{repo}", { owner: "org", repo: "p1-login-abc" })).rejects.toMatchObject({ status: 404 })

    const out = [...err.mock.calls, ...warn.mock.calls].map((c) => c.join(" ")).join("\n")
    expect(out).toContain("[github] request failed status=404")
    expect(out).not.toMatch(/org|p1-login-abc|\/repos/)
  })
})
