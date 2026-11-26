import { describe, expect, it, vi } from "vitest"
import type { InstallationClient } from "@/lib/github/server"
import { botEmail, createKaiGithub } from "@/lib/tickets/kai-github"

const repo = { owner: "org", name: "slotly-x" }
const bot = async () => ({ id: 123456, slug: "reactantlab-test" })

function client(handler: (route: string, params: Record<string, unknown>) => unknown) {
  const request = vi.fn(async (route: string, params: Record<string, unknown>) => ({ data: await handler(route, params) }))
  return { request, get: async () => ({ request }) as unknown as InstallationClient }
}
const httpError = (status: number) => Object.assign(new Error("x"), { status })

describe("createKaiGithub: GitHub REST calls", () => {
  it("reads a branch with the slash kept in the ref and treats 404 as no branch", async () => {
    const c = client((route) => {
      if (route.includes("/git/ref/")) throw httpError(404)
    })
    const kai = createKaiGithub(c.get, bot)
    expect(await kai.getBranchSha(repo, "kai/cancel-booking")).toBeNull()
    expect(c.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/git/ref/{+ref}", { owner: "org", repo: "slotly-x", ref: "heads/kai/cancel-booking" })
    const ok = createKaiGithub(client(() => ({ object: { sha: "abc" } })).get, bot)
    expect(await ok.getBranchSha(repo, "main")).toBe("abc")
  })

  it("creates blobs, a tree on the base tree, a commit with Kai as author and committer, and the ref", async () => {
    const c = client((route) => (route.endsWith("/git/blobs") ? { sha: "b1" } : route.endsWith("/git/trees") ? { sha: "t1" } : route.endsWith("/git/commits") ? { sha: "c1" } : {}))
    const kai = createKaiGithub(c.get, bot)
    expect(await kai.createBlob(repo, "text")).toBe("b1")
    expect(await kai.createTree(repo, "base", [{ path: "a/b.ts", sha: "b1" }])).toBe("t1")
    const author = await kai.identity("Kai")
    expect(author).toEqual({ name: "Kai", email: "123456+reactantlab-test[bot]@users.noreply.github.com" })
    expect(await kai.createCommit(repo, { message: "m", tree: "t1", parent: "p", author, date: "2027-01-11T09:30:00Z" })).toBe("c1")
    expect(await kai.createBranch(repo, "kai/cancel-booking", "c1")).toBe("created")
    const calls = Object.fromEntries(c.request.mock.calls.map(([route, params]) => [route, params]))
    expect(calls["POST /repos/{owner}/{repo}/git/blobs"]).toMatchObject({ content: "text", encoding: "utf-8" })
    expect(calls["POST /repos/{owner}/{repo}/git/trees"]).toMatchObject({ base_tree: "base", tree: [{ path: "a/b.ts", mode: "100644", type: "blob", sha: "b1" }] })
    expect(calls["POST /repos/{owner}/{repo}/git/commits"]).toMatchObject({ parents: ["p"], author: { ...author, date: "2027-01-11T09:30:00Z" }, committer: { ...author, date: "2027-01-11T09:30:00Z" }, tree: "t1" })
    expect(calls["POST /repos/{owner}/{repo}/git/refs"]).toMatchObject({ ref: "refs/heads/kai/cancel-booking", sha: "c1" })
  })

  it("an existing ref (422) is 'exists' only when the branch is really there; another 422 is an error", async () => {
    const exists = createKaiGithub(client((route) => { if (route.endsWith("/git/refs")) throw httpError(422); return { object: { sha: "z" } } }).get, bot)
    expect(await exists.createBranch(repo, "kai/cancel-booking", "c1")).toBe("exists")
    const other = createKaiGithub(client((route) => { throw httpError(route.endsWith("/git/refs") ? 422 : 404) }).get, bot)
    await expect(other.createBranch(repo, "kai/cancel-booking", "c1")).rejects.toMatchObject({ status: 422 })
  })

  it("finds the PR of a branch of this repository (any state, as Bot or not) and opens one", async () => {
    const data = [{ number: 9, state: "closed", merged_at: null, updated_at: "2027-01-11T15:00:00Z", created_at: "2027-01-11T15:00:00Z", title: "t", user: { id: 5, login: "reactantlab-test[bot]" }, head: { ref: "kai/cancel-booking", sha: "s", repo: { id: 1 } }, base: { ref: "main", repo: { id: 1 } } }]
    const c = client((route) => (route === "GET /repos/{owner}/{repo}/pulls" ? data : { number: 12 }))
    const kai = createKaiGithub(c.get, bot)
    const found = await kai.findPullByHead(repo, "kai/cancel-booking")
    expect(found).toMatchObject({ number: 9, state: "closed", author: { id: 5, login: "reactantlab-test[bot]" }, headRef: "kai/cancel-booking" })
    expect(c.request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/pulls", expect.objectContaining({ head: "org:kai/cancel-booking", state: "all" }))
    expect(await kai.createPull(repo, { title: "T", body: "B", head: "kai/cancel-booking", base: "main" })).toBe(12)
    // a fork PR with the same branch name is not ours
    const fork = createKaiGithub(client(() => [{ ...data[0], head: { ...data[0].head, repo: { id: 2 } } }]).get, bot)
    expect(await fork.findPullByHead(repo, "kai/cancel-booking")).toBeNull()
  })

  it("the rate limit is thrown as such", async () => {
    const limited = createKaiGithub(client(() => { throw Object.assign(new Error("x"), { status: 429 }) }).get, bot)
    await expect(limited.createBlob(repo, "t")).rejects.toMatchObject({ name: "GithubRateLimitError" })
  })

  it("the noreply address is <id>+<slug>[bot]@users.noreply.github.com", () => {
    expect(botEmail({ id: 1, slug: "app" })).toBe("1+app[bot]@users.noreply.github.com")
  })
})
