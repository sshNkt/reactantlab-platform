import { describe, expect, it, vi } from "vitest"
import { sweepDeletions, DELETION_SWEEP_LIMIT, UNARCHIVE_MIN_LEFT_MS } from "@/lib/account/sweep"
import { handleCron } from "@/lib/tickets/cron"
import { fakeDeletionStore, fakeGithub, repoOf, deleteDeps, userOf, OLD, ORG } from "./stubs/account-world"

function setup(ids: string[], opts: { paused?: boolean; failIds?: string[]; budgetMs?: number } = {}) {
  const asked: string[] = []
  const listPending = vi.fn(async (_limit: number, _lease: number, o: { onlyWithoutRepos: boolean }) => (void asked.push(o.onlyWithoutRepos ? "no-repos" : "all"), ids))
  const redactOrphans = vi.fn(async () => 3)
  const worlds = new Map(ids.map((id) => [id, fakeDeletionStore({ user: userOf({ id, deletion_started_at: OLD }), runs: [] })]))
  const clock = { t: 0 }
  const deleted: string[] = []
  const sweep = sweepDeletions({
    store: { listPending, redactOrphans, redactExpired: vi.fn(async () => 0) },
    isPaused: async () => opts.paused ?? false,
    budgetMs: opts.budgetMs,
    now: () => clock.t,
    deleteDeps: () => {
      throw new Error("replaced below")
    },
  })
  return { listPending, redactOrphans, worlds, clock, deleted, asked, sweep }
}

describe("sweepDeletions", () => {
  it("takes the limit, goes on after one user fails, blanks orphans at the end", async () => {
    const ids = ["a", "b", "c"]
    const worlds = new Map(ids.map((id) => [id, fakeDeletionStore({ user: userOf({ id, deletion_started_at: OLD }), runs: [] })]))
    worlds.get("a")!.state.failOnce.add("deleteAuthUser")
    const listPending = vi.fn(async () => ids)
    const redactOrphans = vi.fn(async () => 2)
    const seen: string[] = []
    const counts = await sweepDeletions({
      store: { listPending, redactOrphans, redactExpired: vi.fn(async () => 0) },
      isPaused: async () => false,
      deleteDeps: () => {
        // the store of the user being handled: deleteAccount asks getUser(id) first, so pick by the call order
        const id = ids[seen.length]
        seen.push(id)
        return deleteDeps(worlds.get(id)!.store, fakeGithub([]).gh)
      },
    })
    expect(listPending).toHaveBeenCalledWith(DELETION_SWEEP_LIMIT, expect.any(Number), { onlyWithoutRepos: false })
    expect(counts).toMatchObject({ checked: 3, deleted: 2, failed: 1, redacted: 2 })
    expect(redactOrphans).toHaveBeenCalledTimes(1)
  })

  it("while GitHub is paused only users without repositories are asked for, and orphans are still blanked", async () => {
    const s = setup([], { paused: true })
    const counts = await s.sweep
    expect(s.asked).toEqual(["no-repos"])
    expect(counts.redacted).toBe(3)
  })

  it("stops when the time budget is gone", async () => {
    const ids = ["a", "b"]
    const clock = { t: 0 }
    const deleteFn = vi.fn(() => {
      clock.t += 40_000
      const w = fakeDeletionStore({ user: userOf({ id: "x", deletion_started_at: OLD }), runs: [] })
      return deleteDeps(w.store, fakeGithub([]).gh)
    })
    const counts = await sweepDeletions({ store: { listPending: async () => ids, redactOrphans: async () => 0, redactExpired: async () => 0 }, isPaused: async () => false, now: () => clock.t, deleteDeps: deleteFn })
    expect(counts.checked).toBe(1)
  })

  it("canUnarchive turns false when less than 10 s of the budget is left", async () => {
    const clock = { t: 0 }
    let guard: (() => boolean) | undefined
    await sweepDeletions({
      store: { listPending: async () => ["a"], redactOrphans: async () => 0, redactExpired: async () => 0 },
      isPaused: async () => false,
      now: () => clock.t,
      budgetMs: 30_000,
      deleteDeps: (canUnarchive) => {
        guard = canUnarchive
        return deleteDeps(fakeDeletionStore({ user: userOf({ id: "a", deletion_started_at: OLD }), runs: [] }).store, fakeGithub([]).gh)
      },
    })
    expect(guard?.()).toBe(true)
    clock.t = 30_000 - UNARCHIVE_MIN_LEFT_MS + 1
    expect(guard?.()).toBe(false)
  })

  it("a user whose repository does not match is not picked again (listPending skips needs-owner; here: the deletion stops once)", async () => {
    const st = fakeDeletionStore({ user: userOf({ deletion_started_at: OLD }), runs: [{ repo: `${ORG}/r`, repo_id: 5, created_at: OLD }] })
    const gh = fakeGithub([repoOf("r", 6)])
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const counts = await sweepDeletions({ store: { listPending: async () => ["u1"], redactOrphans: async () => 0, redactExpired: async () => 0 }, isPaused: async () => false, deleteDeps: () => deleteDeps(st.store, gh.gh) })
    expect(counts.pending).toBe(1)
    expect(st.state.user?.deletion_needs_owner_at).not.toBeNull()
  })
})

describe("handleCron while paused", () => {
  const req = () => new Request("http://x", { method: "POST", headers: { authorization: "Bearer s" } })
  it("runs whilePaused and not the sweep", async () => {
    const sweep = vi.fn(async () => ({ checked: 0, reconciled: 0, skipped: 0, failed: 0 }))
    const whilePaused = vi.fn(async () => undefined)
    const tasks: Promise<void>[] = []
    const res = await handleCron(req(), { secret: "s", sweep, whilePaused, isPaused: async () => true, defer: (t) => void tasks.push(t()) })
    await Promise.all(tasks)
    expect(res.status).toBe(202)
    expect(sweep).not.toHaveBeenCalled()
    expect(whilePaused).toHaveBeenCalledTimes(1)
  })
})
