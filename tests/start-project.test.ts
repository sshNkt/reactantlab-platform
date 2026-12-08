import { describe, expect, it, vi } from "vitest"
import { baseRepoName, startProject, type InviteStatus, type RunRecord, type StartStore } from "@/lib/projects/start-project"
import { resendInvite } from "@/lib/projects/resend-invite"
import { reconcileInvite } from "@/lib/projects/reconcile"
import { getInviteState } from "@/lib/github/server"
import { DbError } from "@/lib/tickets/errors"

type Call = { route: string; params: Record<string, unknown> }
const T = { invited_at: null, invite_checked_at: null }
const TEMPLATE = { full_name: "reactantlab-dev/slotly-template-p1" }

/** GitHub stub: `repos` maps a repo name to its template (null = not made from our template). */
function fakeGh(opts: { repos?: Record<string, { template: typeof TEMPLATE | null }>; inviteStatus?: number } = {}) {
  const calls: Call[] = []
  const repos = new Map(Object.entries(opts.repos ?? {}))
  let nextId = 100
  const ids = new Map<string, number>()
  const err = (status: number) => Object.assign(new Error("x"), { status })
  const data = (name: string) => {
    if (!ids.has(name)) ids.set(name, nextId++)
    return { id: ids.get(name), name, template_repository: repos.get(name)!.template }
  }
  const gh = {
    request: vi.fn(async (route: string, params: Record<string, unknown>) => {
      calls.push({ route, params })
      if (route === "GET /repos/{owner}/{repo}") {
        if (!repos.has(params.repo as string)) throw err(404)
        return { data: data(params.repo as string) }
      }
      if (route === "POST /repos/{template_owner}/{template_repo}/generate") {
        await Promise.resolve() // let a parallel start interleave before the repository exists
        const name = params.name as string
        if (repos.has(name)) throw err(422)
        repos.set(name, { template: TEMPLATE })
        // the 201 response may omit template_repository: the start must not rely on it
        return { data: { ...data(name), template_repository: undefined } }
      }
      if (route === "PUT /repos/{owner}/{repo}/branches/{branch}/protection") return { data: {} }
      if (route === "PUT /repos/{owner}/{repo}/collaborators/{username}")
        return { status: opts.inviteStatus ?? 201, data: { id: 1 } }
      throw new Error(`unexpected ${route}`)
    }),
    paginate: vi.fn(async () => []),
  }
  return { gh: gh as never, calls, repos }
}

type Row = RunRecord & { user_id: string; sprint_id: string }

function fakeStore(access = "active", login = "Octo-Cat", rows: Row[] = []) {
  const runs = rows
  const store: StartStore = {
    hasRevokedAccess: async () => false,
    getUser: async () => ({ github_login: login, access_status: access }),
    getSprint: async () => ({ id: "sprint-1", projectName: "Slotly", templateRepo: "slotly-template-p1" }),
    findRun: async (u, s) => runs.find((r) => r.user_id === u && r.sprint_id === s) ?? null,
    reserveRun: async (row) => {
      const mine = runs.find((r) => r.user_id === row.user_id && r.sprint_id === row.sprint_id)
      if (mine) return { run: mine }
      // owner trigger: another user already holds this repository name
      if (runs.some((r) => r.repo === row.repo && r.user_id !== row.user_id)) return { conflict: true }
      const created: Row = { id: `run-${runs.length + 1}`, repo_id: null, invite_status: "pending", ...T, ...row }
      runs.push(created)
      return { run: created }
    },
    completeRun: async (_userId, id, data) => {
      const row = runs.find((r) => r.id === id)!
      Object.assign(row, data)
      return row as never
    },
    setInviteStatus: async (u, repoId, status, opts) => {
      runs
        .filter((r) => r.user_id === u && r.repo_id === repoId)
        .forEach((r) => Object.assign(r, { invite_status: status, ...(opts?.invitedAt ? { invited_at: opts.invitedAt } : {}) }))
    },
    touchInviteChecked: async (u, repoId, at) => {
      runs.filter((r) => r.user_id === u && r.repo_id === repoId).forEach((r) => (r.invite_checked_at = at))
    },
  }
  return { store, runs }
}

const waitForMain = async () => true
const base = (store: StartStore, gh: never, extra: object = {}) => ({
  store,
  getGh: async () => gh,
  org: "reactantlab-dev",
  waitForMain,
  randomSuffix: () => "ab12",
  ...extra,
})
const generates = (calls: Call[]) => calls.filter((c) => c.route.endsWith("/generate")).length

describe("startProject", () => {
  it("creates repo, protects main, invites and stores name, repo id and pending status", async () => {
    const { store, runs } = fakeStore()
    const { gh, calls } = fakeGh()
    const result = await startProject("u1", base(store, gh))

    expect(result).toMatchObject({ ok: true, created: true, run: { repo: "reactantlab-dev/slotly-octo-cat", repo_id: 100, invite_status: "pending" } })
    expect(runs).toHaveLength(1)
    const routes = calls.map((c) => c.route)
    expect(routes).toContain("PUT /repos/{owner}/{repo}/branches/{branch}/protection")
    expect(calls.find((c) => c.route.includes("collaborators"))?.params).toMatchObject({ username: "Octo-Cat", permission: "push" })
  })

  it("a second press returns the existing run without touching GitHub", async () => {
    const { store, runs } = fakeStore()
    await startProject("u1", base(store, fakeGh().gh))
    const second = fakeGh()
    const result = await startProject("u1", base(store, second.gh))

    expect(result).toMatchObject({ ok: true, created: false })
    expect(second.calls).toHaveLength(0)
    expect(runs).toHaveLength(1)
  })

  it("parallel presses end with one repository and one run", async () => {
    const { store, runs } = fakeStore()
    const { gh, calls } = fakeGh()
    const results = await Promise.all([startProject("u1", base(store, gh)), startProject("u1", base(store, gh))])

    expect(results.every((r) => r.ok)).toBe(true)
    expect(runs).toHaveLength(1)
    expect(generates(calls)).toBeLessThanOrEqual(2) // the loser sees 422 and continues
    expect(runs[0].repo_id).toBe(100)
  })

  it("does not require template_repository in the 201 response of a newly created repo", async () => {
    const { store } = fakeStore()
    const result = await startProject("u1", base(store, fakeGh().gh)) // the stub omits it on create
    expect(result).toMatchObject({ ok: true, created: true })
  })

  it("fails (and stays retryable) on an unexpected invite response", async () => {
    const { store, runs } = fakeStore()
    const result = await startProject("u1", base(store, fakeGh({ inviteStatus: 200 }).gh))
    expect(result).toEqual({ ok: false, reason: "failed" })
    expect(runs[0].repo_id).toBeNull()
  })

  it("adds a short suffix when the name is taken on GitHub", async () => {
    const { store } = fakeStore()
    const { gh } = fakeGh({ repos: { "slotly-octo-cat": { template: null } } })
    const result = await startProject("u1", base(store, gh))
    expect(result).toMatchObject({ ok: true, run: { repo: "reactantlab-dev/slotly-octo-cat-ab12" } })
  })

  it("adds a suffix when another user's run holds the name", async () => {
    const { store } = fakeStore("active", "Octo-Cat", [
      { id: "x", user_id: "other", sprint_id: "sprint-1", repo: "reactantlab-dev/slotly-octo-cat", repo_id: 5, invite_status: "pending", ...T },
    ])
    const result = await startProject("u1", base(store, fakeGh().gh))
    expect(result).toMatchObject({ ok: true, run: { repo: "reactantlab-dev/slotly-octo-cat-ab12" } })
  })

  it("after a partial failure a retry finishes the same repository and does not create another", async () => {
    const { store, runs } = fakeStore()
    const { gh, calls } = fakeGh()
    const failed = await startProject("u1", base(store, gh, { waitForMain: async () => false }))
    expect(failed).toEqual({ ok: false, reason: "failed" })
    expect(runs[0]).toMatchObject({ repo: "reactantlab-dev/slotly-octo-cat", repo_id: null })

    const retry = await startProject("u1", base(store, gh))
    expect(retry).toMatchObject({ ok: true, run: { repo: "reactantlab-dev/slotly-octo-cat", repo_id: 100 } })
    expect(runs).toHaveLength(1)
    expect(generates(calls)).toBe(1) // the retry finds the existing repository and continues; no second one
  })

  it("keeps the stored name on retry even if the login-based name would differ now", async () => {
    const { store } = fakeStore("active", "Renamed", [
      { id: "r", user_id: "u1", sprint_id: "sprint-1", repo: "reactantlab-dev/slotly-old-name-ab12", repo_id: null, invite_status: "pending", ...T },
    ])
    const { gh } = fakeGh({ repos: { "slotly-old-name-ab12": { template: TEMPLATE } } })
    const result = await startProject("u1", base(store, gh))
    expect(result).toMatchObject({ ok: true, run: { repo: "reactantlab-dev/slotly-old-name-ab12" } })
  })

  it("refuses to adopt an existing repository that was not made from the template", async () => {
    const { store } = fakeStore("active", "Octo-Cat", [
      { id: "r", user_id: "u1", sprint_id: "sprint-1", repo: "reactantlab-dev/slotly-octo-cat", repo_id: null, invite_status: "pending", ...T },
    ])
    const { gh, calls } = fakeGh({ repos: { "slotly-octo-cat": { template: null } } })
    const result = await startProject("u1", base(store, gh))
    expect(result).toEqual({ ok: false, reason: "failed" })
    expect(calls.some((c) => c.route.includes("collaborators"))).toBe(false)
  })

  it("records accepted when GitHub says the user is already a collaborator", async () => {
    const { store } = fakeStore()
    const result = await startProject("u1", base(store, fakeGh({ inviteStatus: 204 }).gh))
    expect(result).toMatchObject({ ok: true, run: { invite_status: "accepted" } })
  })

  it("does not let a waiting user start and makes no GitHub calls", async () => {
    const { store, runs } = fakeStore("waiting")
    const { gh, calls } = fakeGh()
    const result = await startProject("u1", base(store, gh))

    expect(result).toEqual({ ok: false, reason: "forbidden" })
    expect(calls).toHaveLength(0)
    expect(runs).toHaveLength(0)
  })

  it("builds a lower-case base name used only for the first reservation", () => {
    expect(baseRepoName("Slotly", "Octo-Cat")).toBe("slotly-octo-cat")
  })
})

const done = (status: InviteStatus): Row => ({
  id: "r1",
  user_id: "u1",
  sprint_id: "sprint-1",
  repo: "reactantlab-dev/slotly-octo-cat",
  repo_id: 100,
  invite_status: status,
  ...T,
})

describe("resendInvite", () => {
  it("re-invites by the stored repository after the invite expired", async () => {
    const { store, runs } = fakeStore("active", "Octo-Cat", [done("expired")])
    const { gh, calls } = fakeGh()
    const result = await resendInvite("u1", { store, getGh: async () => gh })

    expect(result).toMatchObject({ ok: true, run: { invite_status: "pending" } })
    expect(runs[0].invite_status).toBe("pending")
    expect(calls.find((c) => c.route.includes("collaborators"))?.params).toMatchObject({ repo: "slotly-octo-cat", username: "Octo-Cat" })
  })

  it("does nothing when the invite is not expired", async () => {
    const { store } = fakeStore("active", "Octo-Cat", [done("pending")])
    const { gh, calls } = fakeGh()
    expect(await resendInvite("u1", { store, getGh: async () => gh })).toMatchObject({ ok: true })
    expect(calls).toHaveLength(0)
  })

  it("fails safely on an unconfirmed response and stays expired", async () => {
    const { store, runs } = fakeStore("active", "Octo-Cat", [done("expired")])
    const { gh } = fakeGh({ inviteStatus: 200 })
    expect(await resendInvite("u1", { store, getGh: async () => gh })).toEqual({ ok: false, reason: "failed" })
    expect(runs[0].invite_status).toBe("expired")
  })

  it("stamps invited_at on a successful resend", async () => {
    const { store, runs } = fakeStore("active", "Octo-Cat", [done("expired")])
    const { gh } = fakeGh()
    await resendInvite("u1", { store, getGh: async () => gh })
    expect(runs[0].invited_at).not.toBeNull()
  })

  it("is refused for a waiting user", async () => {
    const { store } = fakeStore("waiting", "Octo-Cat", [done("expired")])
    const { gh, calls } = fakeGh()
    expect(await resendInvite("u1", { store, getGh: async () => gh })).toEqual({ ok: false, reason: "forbidden" })
    expect(calls).toHaveLength(0)
  })
})

describe("reconcileInvite", () => {
  const NOW = Date.parse("2026-11-17T12:00:00Z")
  const ago = (ms: number) => new Date(NOW - ms).toISOString()
  const invitee = { id: 42, login: "octo" }
  const run = { id: "r1", repo: "org/slotly-octo", repo_id: 1, invite_status: "pending" as const, invited_at: ago(60 * 60 * 1000), invite_checked_at: null }
  const notFound = Object.assign(new Error("nf"), { status: 404 })
  const deps = (gh: unknown) => ({
    getGh: async () => gh as never,
    setStatus: vi.fn(async () => undefined),
    markChecked: vi.fn(async () => undefined),
    now: () => NOW,
  })
  const missing = {
    paginate: async () => [],
    request: async () => {
      throw notFound
    },
  }

  it("marks accepted when the invitee is a collaborator", async () => {
    const d = deps({ paginate: async () => [], request: async () => ({ status: 204 }) })
    expect(await reconcileInvite(run, invitee, d)).toBe("accepted")
    expect(d.setStatus).toHaveBeenCalledWith("accepted")
  })

  it("marks expired when the listed invitation has expired=true (matched by id, not login)", async () => {
    const d = deps({ paginate: async () => [{ id: 9, expired: true, invitee: { id: 42, login: "renamed" } }], request: vi.fn() })
    expect(await reconcileInvite(run, invitee, d)).toBe("expired")
    expect(d.setStatus).toHaveBeenCalledWith("expired")
  })

  it("keeps pending for a listed, non-expired invitation and records the check", async () => {
    const d = deps({ paginate: async () => [{ id: 9, expired: false, invitee: { id: 42, login: "octo" } }], request: vi.fn() })
    expect(await reconcileInvite(run, invitee, d)).toBe("pending")
    expect(d.setStatus).not.toHaveBeenCalled()
    expect(d.markChecked).toHaveBeenCalled()
  })

  it("does not match an invitation of another user", async () => {
    const d = deps({ paginate: async () => [{ id: 9, expired: false, invitee: { id: 7, login: "octo" } }], request: async () => { throw notFound } })
    expect(await reconcileInvite(run, invitee, d)).toBe("expired")
  })

  it("marks expired when not listed and not a collaborator, long after the invite", async () => {
    const d = deps(missing)
    expect(await reconcileInvite(run, invitee, d)).toBe("expired")
    expect(d.setStatus).toHaveBeenCalledWith("expired")
  })

  it("does not say expired right after the invite was sent", async () => {
    const d = deps(missing)
    expect(await reconcileInvite({ ...run, invited_at: ago(60 * 1000) }, invitee, d)).toBe("pending")
    expect(d.setStatus).not.toHaveBeenCalled()
  })

  it("does not call GitHub again within the throttle window", async () => {
    const d = deps(missing)
    const getGh = vi.fn(d.getGh)
    expect(await reconcileInvite({ ...run, invite_checked_at: ago(5000) }, invitee, { ...d, getGh })).toBe("pending")
    expect(getGh).not.toHaveBeenCalled()
  })

  it("keeps the stored status when GitHub fails", async () => {
    const d = {
      ...deps(null),
      getGh: async () => {
        throw new Error("boom")
      },
    }
    expect(await reconcileInvite(run, invitee, d)).toBe("pending")
    expect(d.setStatus).not.toHaveBeenCalled()
  })
})

describe("getInviteState", () => {
  it("finds the invitation on a later page (paginates)", async () => {
    const paginate = vi.fn(async () => [
      ...Array.from({ length: 100 }, (_, i) => ({ id: i, invitee: { id: 1000 + i, login: `u${i}` } })),
      { id: 500, expired: true, invitee: { id: 42, login: "octo" } },
    ])
    const gh = { paginate, request: vi.fn() } as never
    expect(await getInviteState(gh, "o", "r", { id: 42, login: "octo" })).toMatchObject({ state: "expired" })
    expect(paginate).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/invitations", expect.objectContaining({ per_page: 100 }))
  })
})

describe("startProject: ticket runs", () => {
  it("prepares the ticket runs after the setup, again for an already finished run, and survives their failure", async () => {
    const { store } = fakeStore()
    const ensure = vi.fn(async () => undefined)
    await startProject("u1", base(store, fakeGh().gh, { ensureTicketRuns: ensure }))
    await startProject("u1", base(store, fakeGh().gh, { ensureTicketRuns: ensure }))
    expect(ensure).toHaveBeenCalledTimes(2)
    expect(ensure).toHaveBeenCalledWith("run-1")

    const failing = fakeStore()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const result = await startProject("u1", base(failing.store, fakeGh().gh, { ensureTicketRuns: async () => Promise.reject(new Error("db down")) }))
    expect(result).toMatchObject({ ok: true })
    spy.mockRestore()
  })

  it("a DbError of the ticket runs step is logged by its label only, never with the driver text", async () => {
    const { store } = fakeStore()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const ensureTicketRuns = async () => Promise.reject(new DbError("ticket_runs insert", 'duplicate key value violates unique constraint "ticket_runs_pkey"'))
    const result = await startProject("u1", base(store, fakeGh().gh, { ensureTicketRuns }))
    expect(result).toMatchObject({ ok: true })
    const logged = spy.mock.calls.map((c) => c.join(" ")).join("\n")
    spy.mockRestore()
    expect(logged).toContain('db_error at=ticket_runs insert')
    expect(logged).not.toMatch(/duplicate|violates|constraint|pkey/)
  })

  const SECRET = "https://x.test/a?t=1 ghs_abcDEF123 connection to 10.0.0.1 failed"
  const capture = async (run: () => Promise<unknown>): Promise<string> => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await run()
      return spy.mock.calls.map((c) => c.join(" ")).join("\n")
    } finally {
      spy.mockRestore()
    }
  }
  const noText = (logged: string) => expect(logged).not.toMatch(/https:|ghs_|10\.0\.0\.1|connection/)
  const http404 = () => Object.assign(new Error(SECRET), { status: 404 })

  it("start project failure is logged by code and status only, never the error text", async () => {
    const { store } = fakeStore()
    const logged = await capture(() => startProject("u1", { ...base(store, fakeGh().gh), getGh: async () => Promise.reject(http404()) }))
    expect(logged).toContain("[projects] start project failed github_http status=404")
    noText(logged)
  })

  it("start project logs a DbError by its label", async () => {
    const { store } = fakeStore()
    const failing = { ...store, getUser: async () => Promise.reject(new DbError("users select", SECRET)) }
    const logged = await capture(() => startProject("u1", base(failing, fakeGh().gh)))
    expect(logged).toContain("[projects] start project failed db_error at=users select")
    noText(logged)
  })

  it("ticket runs failure is logged by code, never the error text", async () => {
    const { store } = fakeStore()
    const logged = await capture(() => startProject("u1", base(store, fakeGh().gh, { ensureTicketRuns: async () => Promise.reject(http404()) })))
    expect(logged).toContain("[projects] start project: ticket runs not created github_http status=404")
    noText(logged)
  })

  it("resend invite failure is logged by code, never the error text", async () => {
    const { store } = fakeStore("active", "Octo-Cat", [done("expired")])
    const logged = await capture(() => resendInvite("u1", { store, getGh: async () => Promise.reject(http404()) }))
    expect(logged).toContain("[projects] resend invite failed github_http status=404")
    noText(logged)
  })

  it("invite reconcile failure is logged by code, never the error text", async () => {
    const run = { id: "r1", repo: "org/slotly-octo", repo_id: 1, invite_status: "pending" as const, invited_at: new Date().toISOString(), invite_checked_at: null }
    const d = { getGh: async () => Promise.reject(new DbError("users select", SECRET)) as never, setStatus: async () => undefined, markChecked: async () => undefined }
    const logged = await capture(() => reconcileInvite(run, { id: 42, login: "octo" }, d))
    expect(logged).toContain("[projects] invite reconcile failed db_error at=users select")
    noText(logged)
  })

  it("no free repository name: logged by a fixed line, the run fails", async () => {
    const { store } = fakeStore()
    // Every candidate name already exists on GitHub.
    const gh = { request: vi.fn(async () => ({ data: { id: 1, name: "x", template_repository: TEMPLATE } })), paginate: vi.fn(async () => []) }
    let n = 0
    const logged = await capture(async () => {
      const result = await startProject("u1", { ...base(store, gh as never), randomSuffix: () => `s${n++}` })
      expect(result).toEqual({ ok: false, reason: "failed" })
    })
    expect(logged).toContain("[projects] start project: no free repository name")
    noText(logged)
  })
})

describe("startProject: logs without personal data (RL-41)", () => {
  it("a repository that was not made from the template is logged by run id, without the name or the login", async () => {
    const { store } = fakeStore("active", "Octo-Cat", [
      { id: "run-1", user_id: "u1", sprint_id: "sprint-1", repo: "reactantlab-dev/slotly-octo-cat", repo_id: null, invite_status: "pending", ...T },
    ])
    const { gh } = fakeGh({ repos: { "slotly-octo-cat": { template: null } } })
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await startProject("u1", base(store, gh))
      const logged = spy.mock.calls.map((c) => c.join(" ")).join("\n")
      expect(logged).toContain("[projects] start project: run=run-1 repository exists but was not created from the template")
      expect(logged).not.toMatch(/slotly-octo-cat|octo-cat|reactantlab-dev/i)
    } finally {
      spy.mockRestore()
    }
  })

  it("a missing main branch is logged by run id, without the name or the login", async () => {
    const { store } = fakeStore()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await startProject("u1", base(store, fakeGh().gh, { waitForMain: async () => false }))
      const logged = spy.mock.calls.map((c) => c.join(" ")).join("\n")
      expect(logged).toContain("[projects] start project: run=run-1 branch main did not appear in the repository")
      expect(logged).not.toMatch(/slotly-octo-cat|octo-cat|reactantlab-dev/i)
    } finally {
      spy.mockRestore()
    }
  })
})
