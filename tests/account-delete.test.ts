import { describe, expect, it, vi } from "vitest"
import { deleteAccount } from "@/lib/account/delete-account"
import { OLD, FRESH, ORG, TEMPLATE, deleteDeps, fakeDeletionStore, fakeGithub, repoOf, userOf } from "./stubs/account-world"

const run = (repo: string | null, repo_id: number | null, created_at = OLD) => ({ repo, repo_id, created_at })
const NAME = `${ORG}/slotly-octo-cat`

function world(opts: { repos?: ReturnType<typeof repoOf>[]; runs?: ReturnType<typeof run>[]; user?: ReturnType<typeof userOf> | null } = {}) {
  const repos = opts.repos ?? [repoOf("slotly-octo-cat", 100, { invitations: [{ id: 7, userId: 42 }], collaborators: [{ id: 42, login: "octo-cat-renamed" }] })]
  const gh = fakeGithub([repoOf(TEMPLATE, 1), ...repos])
  const st = fakeDeletionStore({ user: opts.user, runs: opts.runs ?? [run(NAME, 100)] })
  return { gh, ...st, deps: (over = {}) => deleteDeps(st.store, gh.gh, over) }
}

describe("deleteAccount", () => {
  it("removes access (by github id, not login), archives, deletes the auth user and blanks events", async () => {
    const w = world({ repos: [repoOf("slotly-octo-cat", 100, { invitations: [{ id: 7, userId: 42 }, { id: 8, userId: 99 }], collaborators: [{ id: 42, login: "renamed" }, { id: 5, login: "other" }] })] })
    const signOut = vi.fn(async () => undefined)
    expect(await deleteAccount("u1", { confirmLogin: "  octo-CAT " }, w.deps({ signOut }))).toEqual({ status: "deleted" })
    const repo = w.gh.repos[1]
    expect(repo.archived).toBe(true)
    expect(repo.invitations).toEqual([{ id: 8, userId: 99 }])
    expect(repo.collaborators).toEqual([{ id: 5, login: "other" }])
    expect(w.state.authDeleted).toBe(true)
    expect(w.state.redacted.flat()).toContain(100)
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it("mismatch of the typed login changes nothing", async () => {
    const w = world()
    expect(await deleteAccount("u1", { confirmLogin: "someone" }, w.deps())).toEqual({ status: "mismatch" })
    expect(w.state.user?.deletion_started_at).toBeNull()
    expect(w.gh.request).not.toHaveBeenCalled()
  })

  it("an unknown user is a mismatch with a login and done without one", async () => {
    const w = world({ user: null })
    expect(await deleteAccount("u1", { confirmLogin: "x" }, w.deps())).toEqual({ status: "mismatch" })
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
  })

  it("Try again without the mark is refused; with the mark it needs no login", async () => {
    const w = world()
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "mismatch" })
    w.state.user = userOf({ deletion_started_at: OLD })
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
  })

  it("two workers: the second gets pending and touches nothing", async () => {
    const w = world()
    w.state.leaseHeld = true
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "pending" })
    expect(w.gh.request).not.toHaveBeenCalled()
  })

  it("an archived repository with a collaborator: unarchive -> remove -> archive", async () => {
    const w = world({ repos: [repoOf("slotly-octo-cat", 100, { archived: true, collaborators: [{ id: 42, login: "octo" }] })] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    const patches = w.gh.request.mock.calls.filter((c) => c[0] === "PATCH /repos/{owner}/{repo}").map((c) => (c[1] as { archived: boolean }).archived)
    expect(patches.slice(0, 2)).toEqual([false, true])
    expect(w.gh.repos[1].archived).toBe(true)
    expect(w.gh.repos[1].collaborators).toEqual([])
  })

  it("an archived repository without access is left alone", async () => {
    const w = world({ repos: [repoOf("slotly-octo-cat", 100, { archived: true })] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    expect(w.gh.request.mock.calls.some((c) => c[0] === "PATCH /repos/{owner}/{repo}")).toBe(false)
  })

  it("a failure between unarchive and archive is failed; the repeat takes the normal path", async () => {
    const repos = [repoOf("slotly-octo-cat", 100, { archived: true, collaborators: [{ id: 42, login: "octo" }] })]
    let failArchive = true
    const gh = fakeGithub(repos, { failOn: (route, p) => (route.startsWith("PATCH") && p.archived === true && failArchive ? Object.assign(new Error("x"), { status: 500 }) : null) })
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    const deps = () => deleteDeps(st.store, gh.gh)
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deps())).toEqual({ status: "failed" })
    expect(repos[0].archived).toBe(false)
    expect(repos[0].collaborators).toEqual([])
    failArchive = false
    st.state.expireLease()
    expect(await deleteAccount("u1", {}, deps())).toEqual({ status: "deleted" })
    expect(repos[0].archived).toBe(true)
  })

  it("403 'archived' on a write is not the rate limit: no pause, the repo is read again and the pass goes on", async () => {
    const repos = [repoOf("slotly-octo-cat", 100, { collaborators: [{ id: 42, login: "octo" }] })]
    let first = true
    const gh = fakeGithub(repos, {
      failOn: (route) => {
        if (first && route.startsWith("DELETE")) {
          first = false
          repos[0].archived = true // somebody archived it meanwhile
          return Object.assign(new Error("archived"), { status: 403, response: { headers: { "x-ratelimit-remaining": "4000" } } })
        }
        return null
      },
    })
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    const pause = { isPaused: async () => false, remainingSeconds: async () => null, remember: vi.fn(async () => undefined) }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh, { pause }))).toEqual({ status: "deleted" })
    expect(pause.remember).not.toHaveBeenCalled()
    expect(repos[0].collaborators).toEqual([])
    expect(repos[0].archived).toBe(true)
  })

  it("a real rate limit is remembered and the result is failed", async () => {
    const gh = fakeGithub([repoOf("slotly-octo-cat", 100)], { failOn: (route) => (route === "GET /repos/{owner}/{repo}" ? Object.assign(new Error("x"), { status: 429, response: { headers: { "retry-after": "30" } } }) : null) })
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    const pause = { isPaused: async () => false, remainingSeconds: async () => null, remember: vi.fn(async () => undefined) }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh, { pause }))).toEqual({ status: "failed" })
    expect(pause.remember).toHaveBeenCalledTimes(1)
  })

  it("while GitHub is paused: failed, no request, lease freed", async () => {
    const w = world()
    const pause = { isPaused: async () => true, remainingSeconds: async () => 10, remember: vi.fn(async () => undefined) }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps({ pause }))).toEqual({ status: "failed" })
    expect(w.gh.request).not.toHaveBeenCalled()
    expect(w.state.releases).toEqual(["token-1"]) // the lease is released with its own token (the delay is in the database)
  })

  it("a user without repositories never creates a GitHub client or reads the pause", async () => {
    const w = world({ runs: [] })
    const getGh = vi.fn(async () => w.gh.gh)
    const isPaused = vi.fn(async () => true)
    const pause = { isPaused, remainingSeconds: async () => 10, remember: async () => undefined }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps({ getGh, pause }))).toEqual({ status: "deleted" })
    expect(getGh).not.toHaveBeenCalled()
    expect(isPaused).not.toHaveBeenCalled()
  })

  it("a run with repo_id null: found by name and checked by template; 404 is skipped", async () => {
    const found = world({ runs: [run(NAME, null)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, found.deps())).toEqual({ status: "deleted" })
    expect(found.gh.repos[1].archived).toBe(true)
    const missing = world({ repos: [], runs: [run(NAME, null)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, missing.deps())).toEqual({ status: "deleted" })
  })

  it("a young run with repo_id null keeps the auth user: pending (the start may still finish)", async () => {
    const w = world({ repos: [], runs: [run(NAME, null, FRESH)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "pending" })
    expect(w.state.authDeleted).toBe(false)
    expect(w.state.user?.deletion_started_at).not.toBeNull()
    expect(w.gh.request).not.toHaveBeenCalled() // GitHub is not touched while a start may still run
    // an immediate "Try again" is refused by the lease (it ends about 60 s after the release): still no GitHub
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "pending" })
    expect(w.gh.request).not.toHaveBeenCalled()
    // once the start is old (or finished) and the lease is over, the repeat completes
    w.state.expireLease()
    w.state.runs = [run(NAME, null, OLD)]
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
  })

  it.each([
    ["the id differs", repoOf("slotly-octo-cat", 999), "id_mismatch"],
  ])("%s: the deletion stops once for the owner, nothing is touched, the cron does not retry", async (_n, repo, reason) => {
    const w = world({ repos: [repo] })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "pending" })
    expect(warn).toHaveBeenCalledWith(`[account] deletion needs owner reason=${reason}`)
    expect(w.state.user?.deletion_needs_owner_at).not.toBeNull()
    expect(w.state.authDeleted).toBe(false)
    expect(repo.archived).toBe(false)
    await deleteAccount("u1", {}, w.deps())
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it("a foreign owner and the template itself are skipped, not stopped", async () => {
    const w = world({ repos: [], runs: [run(`${ORG}/${TEMPLATE}`, null), run("other-org/slotly-x", null)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    expect(w.gh.repos[0].archived).toBe(false)
    expect(w.gh.request.mock.calls.some((c) => c[0] === "PATCH /repos/{owner}/{repo}")).toBe(false)
  })

  it("the template is recognised by its GitHub id, not by name or by template_repository", async () => {
    // a copy of the template's id under another name (a renamed template): never touched
    const w = world({ repos: [repoOf("renamed-template", 1)], runs: [run(`${ORG}/renamed-template`, null)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    expect(w.gh.repos[1].archived).toBe(false)
  })

  it("template_repository is not relied on: a repository without that link is archived (known repo id)", async () => {
    const repo = repoOf("slotly-octo-cat", 100, { template: null, collaborators: [{ id: 42, login: "o" }] })
    const w = world({ repos: [repo] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    expect(repo.archived).toBe(true)
    expect(repo.collaborators).toEqual([])
  })

  it("S1: a failure after our unarchive puts the archive back before giving up", async () => {
    const repos = [repoOf("slotly-octo-cat", 100, { archived: true, collaborators: [{ id: 42, login: "octo" }] })]
    const gh = fakeGithub(repos, { failOn: (route) => (route.startsWith("DELETE /repos/{owner}/{repo}/collaborators") ? Object.assign(new Error("x"), { status: 500 }) : null) })
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh))).toEqual({ status: "failed" })
    expect(repos[0].archived).toBe(true)
  })

  it("S1: the tail after deleteUser has no budget guards and brings an unarchive to the end", async () => {
    const repos = [repoOf("slotly-octo-cat", 100)]
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    const gh = fakeGithub(repos)
    // an invitation raced in after the main pass, on an archived repository: the tail must unarchive although the budget is gone
    const original = st.store.deleteAuthUser
    st.store.deleteAuthUser = async (id) => {
      repos[0].invitations.push({ id: 55, userId: 42 })
      return original(id)
    }
    const deps = deleteDeps(st.store, gh.gh, { canUnarchive: () => false, hasTime: () => true })
    let calls = 0
    deps.hasTime = () => ++calls <= 1 // the budget is gone after the first repository check
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deps)).toEqual({ status: "deleted" })
    expect(repos[0].invitations).toEqual([])
    expect(repos[0].archived).toBe(true)
  })

  it("S1/N3: a rate limit in the tail is remembered", async () => {
    const repos = [repoOf("slotly-octo-cat", 100)]
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    let tail = false
    const gh = fakeGithub(repos, { failOn: (route) => (tail && route === "GET /repos/{owner}/{repo}" ? Object.assign(new Error("x"), { status: 429, response: { headers: { "retry-after": "30" } } }) : null) })
    const original = st.store.deleteAuthUser
    st.store.deleteAuthUser = async (id) => {
      tail = true
      return original(id)
    }
    const pause = { isPaused: async () => false, remainingSeconds: async () => null, remember: vi.fn(async () => undefined) }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh, { pause }))).toEqual({ status: "deleted" })
    expect(pause.remember).toHaveBeenCalled()
  })

  it("S3: after a failure the repeat right away does not go to GitHub (the lease ends later); after it, it does", async () => {
    const w = world()
    w.state.failOnce.add("deleteAuthUser")
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "failed" })
    const before = w.gh.request.mock.calls.length
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "pending" })
    expect(w.gh.request.mock.calls.length).toBe(before)
    w.state.expireLease()
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
  })

  it("two runs of one repository are handled once", async () => {
    const w = world({ runs: [run(NAME, 100), run(NAME.toUpperCase().replace(ORG.toUpperCase(), ORG), 100)] })
    await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())
    const reads = w.gh.request.mock.calls.filter((c) => c[0] === "GET /repos/{owner}/{repo}")
    expect(reads.length).toBe(3) // the template id, then step 3 and the tail pass, one read each for the repository
  })

  it("after the auth user is deleted the result stays deleted when the tail fails", async () => {
    const w = world()
    w.state.failOnce.add("redactEvents") // first redact (step 4) would fail -> failed before step 5
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "failed" })
    expect(w.state.authDeleted).toBe(false)
    expect(w.state.releases).toHaveLength(1)
    w.state.expireLease()
    // repeat: step 4 passes; make the tail redact fail
    const original = w.store.redactEvents
    let calls = 0
    w.store.redactEvents = async (ids) => {
      calls += 1
      if (calls === 2) throw new Error("tail")
      return original(ids)
    }
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
    expect(w.state.authDeleted).toBe(true)
  })

  it("a failure of deleteUser is failed and the repeat finishes", async () => {
    const w = world()
    w.state.failOnce.add("deleteAuthUser")
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "failed" })
    w.state.expireLease()
    expect(await deleteAccount("u1", {}, w.deps())).toEqual({ status: "deleted" })
  })

  it("'user not found' from deleteUser is success and the row is removed explicitly", async () => {
    const w = world()
    w.state.authNotFound = true
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())).toEqual({ status: "deleted" })
    expect(w.state.rowDeleted).toBe(true)
  })

  it("a sign-out failure after deletion is still success", async () => {
    const w = world()
    const signOut = vi.fn(async () => {
      throw new Error("x")
    })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps({ signOut }))).toEqual({ status: "deleted" })
  })

  it("an invitation that raced in after step 3 is taken back by the last pass (resend between 3a and 3c)", async () => {
    const repos = [repoOf("slotly-octo-cat", 100)]
    const st = fakeDeletionStore({ runs: [run(NAME, 100)] })
    const gh = fakeGithub(repos)
    // the user is deleted at step 5; right before it a resend adds an invitation to the (already archived) repository
    const original = st.store.deleteAuthUser
    st.store.deleteAuthUser = async (id) => {
      repos[0].invitations.push({ id: 55, userId: 42 })
      return original(id)
    }
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, deleteDeps(st.store, gh.gh))).toEqual({ status: "deleted" })
    expect(repos[0].invitations).toEqual([])
    expect(repos[0].archived).toBe(true)
  })

  it("the cron budget guard: no unarchive when the time is nearly out", async () => {
    const w = world({ repos: [repoOf("slotly-octo-cat", 100, { archived: true, collaborators: [{ id: 42, login: "o" }] })] })
    expect(await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps({ canUnarchive: () => false }))).toEqual({ status: "pending" }) // out of time is a wait, not a failure
    expect(w.gh.repos[1].archived).toBe(true)
  })

  it("never logs login, email or repository name", async () => {
    const w = world()
    w.state.failOnce.add("deleteAuthUser")
    const lines: string[] = []
    for (const m of ["info", "error", "warn"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")))
    await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())
    vi.restoreAllMocks()
    expect(lines.join("\n")).not.toMatch(/octo|slotly/i)
  })

  it("isolation: deleting A never reads or changes the repository of B", async () => {
    const b = repoOf("slotly-bob", 200, { invitations: [{ id: 9, userId: 77 }], collaborators: [{ id: 77, login: "bob" }] })
    const w = world({ repos: [repoOf("slotly-octo-cat", 100), b] })
    await deleteAccount("u1", { confirmLogin: "octo-cat" }, w.deps())
    expect(b.archived).toBe(false)
    expect(b.collaborators).toHaveLength(1)
  })
})

describe("resolveTemplateIds", () => {
  it("N7: a template that is not found is skipped with one info line that names nothing", async () => {
    const { resolveTemplateIds } = await import("@/lib/account/repo-access")
    const gh = fakeGithub([repoOf(TEMPLATE, 1)])
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    expect(await resolveTemplateIds(gh.gh as never, ORG, [TEMPLATE, "missing-template"])).toEqual([1])
    expect(info.mock.calls).toEqual([["[account] template not found"]])
    info.mockRestore()
  })
})
