import { describe, expect, it, vi } from "vitest"
import { createGradeGithub } from "@/lib/tickets/github-api"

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
