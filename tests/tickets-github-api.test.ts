import { describe, expect, it, vi } from "vitest"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { GithubRateLimitError, toRateLimit } from "@/lib/tickets/errors"

const repo = { owner: "org", name: "r" }
const bytes = new Uint8Array([1, 2, 3])
const okFetch = (async () => new Response(bytes)) as unknown as typeof fetch

function client(handlers: Record<string, (p: Record<string, unknown>) => unknown>) {
  return { request: vi.fn(async (route: string, p: Record<string, unknown>) => handlers[route](p)) } as never
}

describe("createGradeGithub", () => {
  it("lists only open PRs whose head is in the base repository", async () => {
    const pull = (n: number, head: number | null) => ({ number: n, state: "open", title: "t", head: { ref: "b", sha: "s", repo: head === null ? null : { id: head } }, base: { repo: { id: 1 } } })
    const gh = createGradeGithub(async () => client({ "GET /repos/{owner}/{repo}/pulls": () => ({ data: [pull(1, 2), pull(2, 1), pull(3, null)] }) }))
    expect((await gh.listOpenPulls(repo, 5)).map((p) => p.number)).toEqual([2])
  })

  it("takes the newest non-expired artifact", async () => {
    const seen: number[] = []
    const gh = createGradeGithub(
      async () =>
        client({
          "GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts": () => ({
            data: { artifacts: [
              { id: 1, expired: false, size_in_bytes: 10, created_at: "2027-01-01T00:00:00Z" },
              { id: 3, expired: true, size_in_bytes: 10, created_at: "2027-01-03T00:00:00Z" },
              { id: 2, expired: false, size_in_bytes: 10, created_at: "2027-01-02T00:00:00Z" },
            ] },
          }),
          "GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format}": (p) => {
            seen.push(p.artifact_id as number)
            return { headers: { location: "https://storage.example/zip" } }
          },
        }),
      okFetch,
    )
    expect(await gh.downloadGradeArtifact(repo, 9, 1000)).toEqual(bytes)
    expect(seen).toEqual([2])
  })

  it("refuses a Location that is not https", async () => {
    const gh = createGradeGithub(
      async () =>
        client({
          "GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts": () => ({ data: { artifacts: [{ id: 1, expired: false, size_in_bytes: 10, created_at: null }] } }),
          "GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format}": () => ({ headers: { location: "http://storage.example/zip" } }),
        }),
      okFetch,
    )
    await expect(gh.downloadGradeArtifact(repo, 9, 1000)).rejects.toThrow("https")
  })
})

describe("GitHub rate limit", () => {
  const failing = (status: number, headers: Record<string, string>) =>
    ({ request: vi.fn(async () => { throw Object.assign(new Error("secret text https://x?token=abc"), { status, response: { headers } }) }) }) as never
  const NOW = Date.parse("2027-01-11T14:00:00Z")

  it("403 with x-ratelimit-remaining 0 becomes GithubRateLimitError, the wait comes from x-ratelimit-reset", async () => {
    const gh = createGradeGithub(async () => failing(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW / 1000 + 90) }))
    const e = await gh.listBranches(repo, 1).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(GithubRateLimitError)
    expect(e).toMatchObject({ status: 403 })
    expect((e as GithubRateLimitError).retryAfterSeconds).toBeGreaterThan(0)
  })

  it("429 with retry-after: the wait is retry-after; even aheadBy and getPull (which swallow 404) pass it up", async () => {
    const gh = createGradeGithub(async () => failing(429, { "retry-after": "30" }))
    await expect(gh.aheadBy(repo, "main", "b")).rejects.toMatchObject({ name: "GithubRateLimitError", status: 429, retryAfterSeconds: 30 })
    await expect(gh.getPull(repo, 1)).rejects.toBeInstanceOf(GithubRateLimitError)
  })

  it("429 is always the limit: without any header the documented minimum of 60 s", () => {
    expect(toRateLimit(Object.assign(new Error("x"), { status: 429, response: { headers: {} } }), NOW)).toMatchObject({ status: 429, retryAfterSeconds: 60 })
    expect(toRateLimit(Object.assign(new Error("x"), { status: 429 }), NOW)).toMatchObject({ retryAfterSeconds: 60 })
  })

  it("a 403 without those headers (permissions) and a 404 stay plain errors", () => {
    expect(toRateLimit(Object.assign(new Error("x"), { status: 403, response: { headers: { "x-ratelimit-remaining": "12" } } }), NOW)).toBeNull()
    expect(toRateLimit(Object.assign(new Error("x"), { status: 404, response: { headers: { "retry-after": "5" } } }), NOW)).toBeNull()
    expect(toRateLimit(new Error("x"), NOW)).toBeNull()
  })
})

describe("listBranches", () => {
  it("returns name and head sha, skips entries without a sha", async () => {
    const gh = createGradeGithub(async () => client({ "GET /repos/{owner}/{repo}/branches": () => ({ data: [{ name: "a", commit: { sha: "s1" } }, { name: "b" }] }) }))
    expect(await gh.listBranches(repo, 3)).toEqual([{ name: "a", sha: "s1" }])
  })
})
