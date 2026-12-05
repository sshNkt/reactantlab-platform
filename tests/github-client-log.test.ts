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
    expect(out).toBe("[github] request failed method=GET status=404 id=X")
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
    githubLog.warn("unknown notice about GET /repos/org/p1-login-abc")
    expect(warn.mock.calls).toEqual([["[github] warning source=auth-app"], ["[github] warning"]])
  })

  it("drops a request id of an unexpected shape and a non-HTTP method", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    githubLog.error("GET /repos/org/r - 500 with id a/b?c in 5ms")
    githubLog.error("FOO /repos/org/r - 500 with id AB:12 in 5ms")
    expect(err.mock.calls).toEqual([["[github] request failed method=GET status=500"], ["[github] request failed status=500 id=AB:12"]])
  })

  it("marks deprecation and rename notices without their text", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    githubLog.warn('[@octokit/request] "GET https://api.github.com/repos/org/p1-x" is deprecated. It is scheduled to be removed on 2030')
    githubLog.warn("octokit.repos.foo() has been renamed to octokit.repos.bar() for org/p1-x")
    expect(warn.mock.calls).toEqual([["[github] warning source=request kind=deprecated"], ["[github] warning kind=deprecated"]])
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
    expect(out).toContain("[github] request failed method=GET status=404")
    expect(out).not.toMatch(/org|p1-login-abc|\/repos/)
  })

  it("logs a deprecation warning of the request layer as a label, without the URL or the repository name", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    })
    vi.stubEnv("GITHUB_APP_ID", "123")
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "456")
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey)
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input)
        const type = { "content-type": "application/json", "x-github-request-id": "X" }
        if (url.includes("/access_tokens")) {
          return new Response(JSON.stringify({ token: "stub-token", expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {}, repository_selection: "all" }), { status: 201, headers: type })
        }
        const headers = { ...type, deprecation: "true", sunset: "Wed, 01 Jan 2031 00:00:00 GMT", link: '<https://docs.github.com/x>; rel="deprecation"' }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers })
      }),
    )
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)

    const gh = await getInstallationClient(createGitHubApp())
    await gh.request("GET /repos/{owner}/{repo}", { owner: "org", repo: "p1-login-abc" })

    const out = [...err.mock.calls, ...warn.mock.calls, ...info.mock.calls].map((c) => c.join(" ")).join("\n")
    expect(out).toContain("[github] warning source=request kind=deprecated")
    expect(out).not.toMatch(/org|p1-login-abc|https?:|\/repos|docs\.github/)
  })
})
