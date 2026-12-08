import { describe, expect, it } from "vitest"
import { startProject, type RunRecord, type StartStore } from "@/lib/projects/start-project"
import { resendInvite } from "@/lib/projects/resend-invite"
import { fakeGithub, repoOf, ORG, TEMPLATE } from "./stubs/account-world"

/** A GitHub stub that also creates repositories and takes invitations, for the start. */
function startWorld(userAt: (step: string) => "live" | "marked" | "gone") {
  const repos: ReturnType<typeof repoOf>[] = []
  const base = fakeGithub(repos)
  let step = "start"
  const calls: string[] = []
  const gh = {
    request: async (route: string, p: Record<string, unknown>) => {
      calls.push(route)
      if (route === "POST /repos/{template_owner}/{template_repo}/generate") {
        const r = repoOf(p.name as string, 500)
        repos.push(r)
        step = "created"
        return { data: { id: r.id, name: r.name, owner: { login: ORG }, template_repository: undefined } }
      }
      if (route === "PUT /repos/{owner}/{repo}/branches/{branch}/protection") return { data: {} }
      if (route === "GET /repos/{owner}/{repo}/branches/{branch}") return { data: {} }
      if (route === "PUT /repos/{owner}/{repo}/collaborators/{username}") {
        repos[0].invitations.push({ id: 77, userId: 42 })
        step = "invited"
        return { status: 201, data: { id: 77 } }
      }
      return base.gh.request(route, p)
    },
    paginate: (route: string, p: Record<string, unknown>) => base.gh.paginate(route, p),
  }
  const runs: (RunRecord & { user_id: string; sprint_id: string })[] = []
  const store: StartStore = {
    hasRevokedAccess: async () => false,
    getUser: async () => {
      const s = userAt(step)
      if (s === "gone") return null
      return { github_login: "octo", access_status: "active", github_id: 42, deletion_started_at: s === "marked" ? "2026-12-03T10:00:00Z" : null }
    },
    getSprint: async () => ({ id: "s1", projectName: "Slotly", templateRepo: TEMPLATE }),
    findRun: async () => runs[0] ?? null,
    reserveRun: async (row) => {
      const r = { id: "run1", repo_id: null, invite_status: "pending" as const, invited_at: null, invite_checked_at: null, ...row }
      runs.push(r)
      return { run: r }
    },
    completeRun: async (_userId, id, data) => Object.assign(runs.find((r) => r.id === id)!, data) as never,
    setInviteStatus: async () => undefined,
    touchInviteChecked: async () => undefined,
  }
  // the template repo must exist for the "exists but not from template" branch only; create path is used here
  repos.push(repoOf(TEMPLATE, 1))
  return { repos, store, gh: gh as never, calls }
}

const deps = (w: ReturnType<typeof startWorld>) => ({ store: w.store, getGh: async () => w.gh, org: ORG, waitForMain: async () => true, randomSuffix: () => "abcd" })

describe("startProject and the deletion (RL-16)", () => {
  it("refuses a user that already has the mark", async () => {
    const w = startWorld(() => "marked")
    expect(await startProject("u1", deps(w))).toEqual({ ok: false, reason: "forbidden" })
    expect(w.calls.some((c) => c.startsWith("POST"))).toBe(false)
  })

  it("the mark appears after the name is reserved: nothing is created", async () => {
    const w = startWorld((step) => (step === "start" ? "live" : "marked"))
    let reads = 0
    const orig = w.store.getUser
    w.store.getUser = async (id) => (++reads <= 1 ? orig(id) : { github_login: "octo", access_status: "active", github_id: 42, deletion_started_at: "x" })
    expect(await startProject("u1", deps(w))).toEqual({ ok: false, reason: "forbidden" })
    expect(w.calls.some((c) => c.startsWith("POST"))).toBe(false)
  })

  it("the mark appears after the repository was created: no invitation, repository archived (same step-3 function)", async () => {
    const w = startWorld((step) => (step === "created" ? "marked" : "live"))
    expect(await startProject("u1", deps(w))).toEqual({ ok: false, reason: "forbidden" })
    expect(w.calls.some((c) => c.startsWith("PUT /repos/{owner}/{repo}/collaborators"))).toBe(false)
    expect(w.repos.find((r) => r.id === 500)?.archived).toBe(true)
  })

  it("the user is deleted after the invitation: the invitation is taken back and the repository archived", async () => {
    const w = startWorld((step) => (step === "invited" ? "gone" : "live"))
    expect(await startProject("u1", deps(w))).toEqual({ ok: false, reason: "forbidden" })
    const repo = w.repos.find((r) => r.id === 500)!
    expect(repo.invitations).toEqual([])
    expect(repo.archived).toBe(true)
  })

  it("compensation also works on a repository that is already archived", async () => {
    const w = startWorld((step) => (step === "invited" ? "gone" : "live"))
    const original = w.gh as unknown as { request: (r: string, p: Record<string, unknown>) => Promise<unknown> }
    const inner = original.request
    original.request = async (route, p) => {
      const res = await inner(route, p)
      if (route.startsWith("PUT /repos/{owner}/{repo}/collaborators")) w.repos.find((r) => r.id === 500)!.archived = true // archived by someone meanwhile
      return res
    }
    await startProject("u1", deps(w))
    const repo = w.repos.find((r) => r.id === 500)!
    expect(repo.invitations).toEqual([])
    expect(repo.archived).toBe(true)
  })
})

describe("resendInvite and the deletion", () => {
  it("refuses a marked user and does not send", async () => {
    const calls: string[] = []
    const store = {
      hasRevokedAccess: async () => false,
      getUser: async () => ({ github_login: "octo", access_status: "active", github_id: 42, deletion_started_at: "x" }),
      getSprint: async () => null,
      findRun: async () => null,
      setInviteStatus: async () => undefined,
    }
    const r = await resendInvite("u1", { store, getGh: async () => ({ request: async (route: string) => void calls.push(route) }) as never })
    expect(r).toEqual({ ok: false, reason: "forbidden" })
    expect(calls).toEqual([])
  })
})
