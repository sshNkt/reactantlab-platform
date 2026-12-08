import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import { claimRows } from "./stubs/claim-rows"
import { looksLikeUserGone } from "@/lib/account/user-gone"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
import { drainPendingReviews } from "@/lib/reviews/drain"
import { startProject } from "@/lib/projects/start-project"
import { deleteAccount } from "@/lib/account/delete-account"
import { sweepDeletions } from "@/lib/account/sweep"
import { ORG, TEMPLATE, OLD, deleteDeps, fakeDeletionStore, fakeGithub, repoOf, userOf } from "./stubs/account-world"

const SECRET = "s"
const post = (body: string, event: string, id: string) =>
  new Request("http://x", { method: "POST", body, headers: { "x-github-event": event, "x-github-delivery": id, "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") } })
const body = JSON.stringify({ action: "added", member: { id: 1 }, repository: { id: 900, full_name: "o/r" } })

function webhookStore(liveAfterError: boolean) {
  const { methods } = claimRows()
  let lookups = 0
  const store: EventStore = {
    ...methods,
    // first lookup (before the claim): live; after the failure: as given
    hasLiveRunForRepo: async () => (++lookups === 1 ? true : liveAfterError),
    findRunsByRepoId: async () => {
      throw Object.assign(new Error("boom"), { status: 403 })
    },
    getGithubId: async () => 1,
    markInviteAccepted: async () => undefined,
  }
  const processed = vi.spyOn(store, "markProcessed")
  const release = vi.spyOn(store, "releaseClaim")
  return { store, processed, release }
}

describe("webhook: an error after the user was deleted is not an error", () => {
  it("sync path: 200, info, marked processed, claim not released, no console.error", async () => {
    const w = webhookStore(false)
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const res = await handleWebhook(post(body, "member", "g1"), { secret: SECRET, store: () => w.store })
    expect(res.status).toBe(200)
    expect(err).not.toHaveBeenCalled()
    expect(info.mock.calls.flat().join(" ")).toContain("user gone, skipped")
    expect(w.processed).toHaveBeenCalled()
    expect(w.release).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
  it("deferred path (workflow_run): same, no error line", async () => {
    const w = webhookStore(false)
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    const tasks: Promise<void>[] = []
    const b = JSON.stringify({ action: "completed", repository: { id: 900, full_name: "o/r" } })
    const tickets = vi.fn(() => {
      throw new Error("boom")
    })
    const res = await handleWebhook(post(b, "workflow_run", "g2"), { secret: SECRET, store: () => w.store, tickets, defer: (t) => void tasks.push(t()) })
    await Promise.all(tasks)
    expect(res.status).toBe(200)
    expect(err).not.toHaveBeenCalled()
    expect(w.release).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
  it("a live repository keeps the old behaviour: 500 and the claim is released", async () => {
    const w = webhookStore(true)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const res = await handleWebhook(post(body, "member", "g3"), { secret: SECRET, store: () => w.store })
    expect(res.status).toBe(500)
    expect(w.release).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe("looksLikeUserGone", () => {
  it("accepts the 403 of an archived repository, not a rate limit 403", () => {
    expect(looksLikeUserGone(Object.assign(new Error("x"), { status: 403 }))).toBe(true)
    expect(looksLikeUserGone(Object.assign(new Error("x"), { status: 403, response: { headers: { "x-ratelimit-remaining": "0" } } }))).toBe(false)
  })
})

describe("review queue skips users with the deletion mark", () => {
  it("listPendingIds filters on users.deletion_started_at is null", async () => {
    const calls: [string, unknown[]][] = []
    const chain: Record<string, unknown> = {}
    for (const m of ["select", "is", "eq", "or", "order"]) chain[m] = (...a: unknown[]) => (calls.push([m, a]), chain)
    chain.limit = async () => ({ data: [{ id: "r1" }], error: null })
    const none: Record<string, unknown> = {}
    for (const m of ["select", "not", "in"]) none[m] = () => none
    none.limit = async () => ({ data: [], error: null })
    const store = createSupabaseReviewStore({ from: (t: string) => (t === "reviews" ? chain : none) } as never)
    expect(await store.listPendingIds(5)).toEqual(["r1"])
    expect(calls).toContainEqual(["is", ["users.deletion_started_at", null]])
    expect((calls.find((c) => c[0] === "select")![1][0] as string)).toContain("users!inner(deletion_started_at)")
  })
  it("drain on an empty queue (the marked user's rows are not listed) calls no worker and no AI", async () => {
    const claim = vi.fn()
    const store = { listPendingIds: async () => [], claim } as never
    expect(await drainPendingReviews({ live: true, store } as never)).toBe(0)
    expect(claim).not.toHaveBeenCalled()
  })
})

describe("startProject general catch", () => {
  it("a failure after the user was deleted: compensation + forbidden, no error line; a live user keeps 'failed'", async () => {
    const repos = [repoOf(TEMPLATE, 1)]
    const base = fakeGithub(repos)
    let live = true
    const gh = {
      request: async (route: string, p: Record<string, unknown>) => {
        if (route === "POST /repos/{template_owner}/{template_repo}/generate") {
          repos.push(repoOf(p.name as string, 500))
          return { data: { id: 500, name: p.name, owner: { login: ORG }, template_repository: undefined } }
        }
        if (route === "GET /repos/{owner}/{repo}/branches/{branch}") return { data: {} }
        if (route === "PUT /repos/{owner}/{repo}/branches/{branch}/protection") {
          live = false // the user is deleted while main is being protected
          throw Object.assign(new Error("x"), { status: 500 })
        }
        return base.gh.request(route, p)
      },
      paginate: base.gh.paginate,
    }
    const store = {
      hasRevokedAccess: async () => false,
      getUser: async () => (live ? { github_login: "octo", access_status: "active", github_id: 42, deletion_started_at: null } : null),
      getSprint: async () => ({ id: "s", projectName: "Slotly", templateRepo: TEMPLATE }),
      findRun: async () => null,
      reserveRun: async (r: { repo: string }) => ({ run: { id: "run", repo: r.repo, repo_id: null, invite_status: "pending", invited_at: null, invite_checked_at: null } }),
      completeRun: async () => {
        throw new Error("n/a")
      },
      setInviteStatus: async () => undefined,
      touchInviteChecked: async () => undefined,
    }
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    const r = await startProject("u1", { store: store as never, getGh: async () => gh as never, org: ORG, waitForMain: async () => true, randomSuffix: () => "ab" })
    expect(r).toEqual({ ok: false, reason: "forbidden" })
    expect(repos.find((x) => x.id === 500)?.archived).toBe(true)
    expect(err).not.toHaveBeenCalled()
    // live user: the same failure is a plain failed start with an error line
    live = true
    repos.splice(1)
    const again = vi.fn(() => {
      live = true
    })
    again()
    const failing = { ...gh, request: async (route: string, p: Record<string, unknown>) => (route.startsWith("PUT /repos/{owner}/{repo}/branches") ? Promise.reject(Object.assign(new Error("x"), { status: 500 })) : gh.request(route, p)) }
    const r2 = await startProject("u1", { store: store as never, getGh: async () => failing as never, org: ORG, waitForMain: async () => true, randomSuffix: () => "cd" })
    expect(r2).toEqual({ ok: false, reason: "failed" })
    expect(err).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe("deletion polish", () => {
  it("needs_owner: pending at once, no GitHub, no lease (also for Try again)", async () => {
    const st = fakeDeletionStore({ user: userOf({ deletion_started_at: OLD, deletion_needs_owner_at: OLD }), runs: [{ repo: `${ORG}/r`, repo_id: 1, created_at: OLD }] })
    const gh = fakeGithub([repoOf("r", 1)])
    expect(await deleteAccount("u1", {}, deleteDeps(st.store, gh.gh))).toEqual({ status: "pending" })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh))).toEqual({ status: "pending" })
    expect(gh.request).not.toHaveBeenCalled()
    expect(st.state.leaseHeld).toBe(false)
  })

  it("the sweep checks the budget before every repository: the second repository is not touched", async () => {
    const clock = { t: 0 }
    const repos = [repoOf("a", 1), repoOf("b", 2)]
    const gh = fakeGithub(repos)
    const orig = gh.request.getMockImplementation()!
    gh.request.mockImplementation(async (route: string, p: Record<string, unknown>) => {
      const out = await orig(route, p)
      if (route.startsWith("PATCH")) clock.t += 40_000 // the first repository used up the budget
      return out
    })
    const st = fakeDeletionStore({
      user: userOf({ id: "u1", deletion_started_at: OLD }),
      runs: [
        { repo: `${ORG}/a`, repo_id: 1, created_at: OLD },
        { repo: `${ORG}/b`, repo_id: 2, created_at: OLD },
      ],
    })
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    const counts = await sweepDeletions({
      store: { listPending: async () => ["u1"], redactOrphans: async () => 0, redactExpired: async () => 0 },
      isPaused: async () => false,
      now: () => clock.t,
      deleteDeps: (canUnarchive, hasTime) => deleteDeps(st.store, gh.gh, { canUnarchive, hasTime }),
    })
    expect(counts).toMatchObject({ pending: 1, failed: 0 }) // out of time is a wait (N1)
    expect(repos[0].archived).toBe(true)
    expect(repos[1].archived).toBe(false)
    vi.restoreAllMocks()
  })
})
