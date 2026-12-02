import { afterEach, describe, expect, it, vi } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { BOT_AUTHOR, fakeKai } from "./stubs/kai"
import { ev, evMirrored, passReport, pullPayload, pushPayload, world } from "./stubs/ticket-world"

/** RL-25: the records of ONE branch are ordered by the time of the observation (taken before GitHub is read). */
const T0 = Date.parse("2027-01-11T14:00:00Z")
const A = "a".repeat(40)
const B = "b".repeat(40)
const C = "c".repeat(40)
const BR = "slot-101-fix"
const at = (ms: number) => new Date(T0 + ms)

afterEach(() => vi.restoreAllMocks())

async function ready() {
  const w = world()
  await w.start()
  return w
}
const pushes = (w: Awaited<ReturnType<typeof ready>>) => w.activity.filter((a) => a.kind === "branch_pushed")
const obs = (w: Awaited<ReturnType<typeof ready>>, branch = BR) => w.byCode("SLOT-101").branch_obs[branch]
const id = (w: Awaited<ReturnType<typeof ready>>) => w.byCode("SLOT-101").id

describe("ticket_record_branch_head (the store contract)", () => {
  it("a newer observation replaces, an older or an equal one is stale and writes nothing", async () => {
    const w = await ready()
    expect(await w.store.recordBranchHead(id(w), BR, A, at(1000))).toEqual({ changed: true, stale: false })
    expect(await w.store.recordBranchHead(id(w), BR, B, at(500))).toEqual({ changed: false, stale: true })
    expect(await w.store.recordBranchHead(id(w), BR, B, at(1000))).toEqual({ changed: false, stale: true }) // equal = stale
    expect(obs(w)).toEqual({ sha: A, at: at(1000).toISOString() })
    expect(await w.store.recordBranchHead(id(w), BR, B, at(2000))).toEqual({ changed: true, stale: false })
    expect(obs(w)?.sha).toBe(B)
  })

  it("the same sha again: nothing is written, the time is not moved and the revision stays", async () => {
    const w = await ready()
    await w.store.recordBranchHead(id(w), BR, A, at(1000))
    const revision = w.revisionOf(id(w))
    expect(await w.store.recordBranchHead(id(w), BR, A, at(5000))).toEqual({ changed: false, stale: false })
    expect(obs(w)?.at).toBe(at(1000).toISOString())
    expect(w.revisionOf(id(w))).toBe(revision)
  })

  it("a delete leaves a tombstone: a late push does not bring the branch back, a late delete does not erase a recreated branch", async () => {
    const w = await ready()
    await w.store.recordBranchHead(id(w), BR, A, at(1000))
    expect(await w.store.recordBranchHead(id(w), BR, null, at(3000))).toEqual({ changed: true, stale: false })
    expect(obs(w)).toEqual({ sha: null, at: at(3000).toISOString() })
    expect(w.byCode("SLOT-101").branch_heads).toEqual({})
    expect(await w.store.recordBranchHead(id(w), BR, B, at(2000))).toEqual({ changed: false, stale: true }) // late push
    expect(await w.store.recordBranchHead(id(w), BR, C, at(4000))).toEqual({ changed: true, stale: false }) // recreated
    expect(await w.store.recordBranchHead(id(w), BR, null, at(3500))).toEqual({ changed: false, stale: true }) // late delete
    expect(obs(w)?.sha).toBe(C)
  })

  it("an observation from the future (more than 5 minutes ahead) is refused", async () => {
    const w = await ready()
    await expect(w.store.recordBranchHead(id(w), BR, A, new Date(w.clock.now + 6 * 60_000))).rejects.toThrow()
    expect(obs(w)).toBeUndefined()
  })
})

describe("the push webhook against the reconcile, both orders", () => {
  it("webhook first, then the reconcile: one push, the reconcile finds nothing changed", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    await ev(w, "push", null, pushPayload(BR, { after: A }))
    expect(obs(w)).toMatchObject({ sha: A })
    expect(pushes(w)).toHaveLength(1)
    const pushedAt = w.byCode("SLOT-101").pushed_at
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(pushes(w)).toHaveLength(1)
    expect(w.byCode("SLOT-101").pushed_at).toBe(pushedAt)
  })

  it("reconcile first, then a LATE webhook of an older state: the head is not rolled back and no push is counted", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, B)
    w.clock.now += 10_000
    await reconcile(w.deps, "u1") // observed B at T0+10s
    expect(obs(w)?.sha).toBe(B)
    const pushedAt = w.byCode("SLOT-101").pushed_at
    // the webhook read GitHub earlier (T0+5s) and saw A
    w.clock.now = T0 + 5_000
    w.branchShas.set(BR, A)
    await ev(w, "push", null, pushPayload(BR, { after: A }))
    expect(obs(w)?.sha).toBe(B)
    expect(w.byCode("SLOT-101").pushed_at).toBe(pushedAt)
    expect(pushes(w)).toHaveLength(1)
  })

  it("webhook first, then a LATE reconcile pass of an older listing: nothing is rolled back and no second push is counted", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, B)
    w.clock.now = T0 + 20_000
    await ev(w, "push", null, pushPayload(BR, { after: B })) // observed B at T0+20s
    const pushedAt = w.byCode("SLOT-101").pushed_at
    // a slow pass listed the branches at T0+10s, when it was at A
    w.branchShas.set(BR, A)
    w.clock.now = T0 + 10_000
    await reconcile(w.deps, "u1")
    expect(obs(w)?.sha).toBe(B)
    expect(w.byCode("SLOT-101").pushed_at).toBe(pushedAt)
    expect(pushes(w)).toHaveLength(1)
  })

  it("a delete, then the late push of the old branch: the tombstone holds; the same branch created again is a push", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    w.clock.now = T0 + 1000
    await ev(w, "push", null, pushPayload(BR, { after: A }))
    w.branches.delete(BR)
    w.clock.now = T0 + 10_000
    await ev(w, "push", null, { ref: `refs/heads/${BR}`, repository: { id: 900, full_name: "org/slotly-octo" }, deleted: true, after: "0".repeat(40) })
    expect(obs(w)).toMatchObject({ sha: null })
    // a late event of the old push: it read GitHub at T0+5s, when the branch still existed
    w.branches.set(BR, 1)
    w.clock.now = T0 + 5_000
    await ev(w, "push", null, pushPayload(BR, { after: A }))
    expect(obs(w)).toMatchObject({ sha: null })
    // created again at the same commit: counted as a push by the reconcile
    w.clock.now = T0 + 20_000
    const before = w.byCode("SLOT-101").pushed_at
    await reconcile(w.deps, "u1")
    expect(obs(w)).toMatchObject({ sha: A })
    expect(w.byCode("SLOT-101").pushed_at).not.toBe(before)
  })

  it("a LATE delete does not erase the record of a branch that was created again", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, C)
    w.clock.now = T0 + 10_000
    await reconcile(w.deps, "u1") // the branch (created again) is observed at T0+10s
    w.branches.delete(BR) // the delete event read GitHub at T0+5s, before it was created again
    w.clock.now = T0 + 5_000
    await ev(w, "push", null, { ref: `refs/heads/${BR}`, repository: { id: 900, full_name: "org/slotly-octo" }, deleted: true, after: "0".repeat(40) })
    expect(obs(w)).toMatchObject({ sha: C })
  })

  it("`deleted: true` for a branch that exists (created again): nothing is written, neither a tombstone nor the current sha", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, B)
    await ev(w, "push", null, { ref: `refs/heads/${BR}`, repository: { id: 900, full_name: "org/slotly-octo" }, deleted: true, after: "0".repeat(40) })
    expect(obs(w)).toBeUndefined()
  })

  it("race: the student pushed X, then a LATE delete event arrives -> nothing is written and the reconcile counts the student's Push", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    await ev(w, "push", null, { ref: `refs/heads/${BR}`, repository: { id: 900, full_name: "org/slotly-octo" }, deleted: true, after: "0".repeat(40) })
    expect(obs(w)).toBeUndefined()
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(pushes(w)).toHaveLength(1)
    expect(obs(w)?.sha).toBe(A)
  })

  it("a 404 of get a branch WITHOUT `deleted` writes no tombstone (the reconcile heals it); the push itself is recorded", async () => {
    const w = await ready()
    await ev(w, "push", null, pushPayload(BR, { after: A }))
    expect(obs(w)).toBeUndefined()
    expect(pushes(w)).toHaveLength(1)
  })

  it("known limit: a push without commits during the pause is not seen by the reconcile as a Branch before the first commit", async () => {
    const w = await ready()
    const pause = { isPaused: async () => true, remainingSeconds: async () => 60, remember: async () => undefined }
    w.branches.set(BR, 0)
    w.branchShas.set(BR, A)
    await ev({ ...w, deps: { ...w.deps, pause } }, "push", null, pushPayload(BR, { after: A, commits: [] })) // handled by nobody: the pause
    w.clock.now += 61_000
    await reconcile(w.deps, "u1") // after the pause: a branch with no commit ahead of main is not marked
    expect(w.byCode("SLOT-101").branch_pushed_at).toBeNull()
    expect(pushes(w)).toHaveLength(0)
  })

  it("a push without commits records no head", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    await ev(w, "push", null, pushPayload(BR, { after: A, commits: [] }))
    expect(obs(w)).toBeUndefined()
  })

  it("the reconcile does not touch a branch that a newer observation recorded while it listed", async () => {
    const w = await ready()
    await w.store.recordBranchHead(id(w), BR, B, at(60_000))
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    w.clock.now = T0 + 30_000
    await reconcile(w.deps, "u1")
    expect(obs(w)?.sha).toBe(B)
    expect(pushes(w)).toHaveLength(0)
    expect(w.gh.aheadBy).not.toHaveBeenCalled()
  })
})

describe("Kai's commit in the reconcile (code_review only)", () => {
  async function sprint2() {
    const w = world({ runs: [{ id: "sr1", sprint_id: "s2", sprint_position: 2 }] })
    w.clock.step = 1
    await w.start()
    const k = fakeKai(w)
    const deps = { ...w.deps, kai: k.deps }
    await evMirrored({ ...w, deps }, "pull_request", "opened", pullPayload(5, "slot-201-work", "sha-5"))
    passReport(w, "SLOT-201", "sha-5", 905)
    await evMirrored({ ...w, deps }, "pull_request", "closed", pullPayload(5, "slot-201-work", "sha-5", "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
    return { w, deps }
  }
  const KAI = "kai/cancel-booking"
  const bot = { id: BOT_AUTHOR.id, login: BOT_AUTHOR.login }

  it("author and committer both our App: no Push, the head is recorded", async () => {
    const { w, deps } = await sprint2()
    w.branches.set(KAI, 1)
    w.branchShas.set(KAI, A)
    w.commitAuthors.set(A, { author: bot, committer: bot })
    w.clock.now += 61_000
    await reconcile(deps, "u1")
    expect(w.byCode("SLOT-202").pushed_at).toBeNull()
    expect(w.activity.some((a) => a.kind === "branch_pushed")).toBe(false)
    expect(w.byCode("SLOT-202").branch_obs[KAI]?.sha).toBe(A)
  })

  it("a student's rebase over Kai's commit (the head is the student's) is a Push", async () => {
    const { w, deps } = await sprint2()
    w.branches.set(KAI, 2)
    w.branchShas.set(KAI, B)
    w.commitAuthors.set(B, { author: { id: 7, login: "student" }, committer: { id: 7, login: "student" } })
    w.clock.now += 61_000
    await reconcile(deps, "u1")
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
    expect(w.byCode("SLOT-202").branch_obs[KAI]?.sha).toBe(B)
  })

  it("only one of the two is our App (author Kai, committer the student): a Push", async () => {
    const { w, deps } = await sprint2()
    w.branches.set(KAI, 2)
    w.branchShas.set(KAI, C)
    w.commitAuthors.set(C, { author: bot, committer: { id: 7, login: "student" } })
    w.clock.now += 61_000
    await reconcile(deps, "u1")
    expect(w.byCode("SLOT-202").pushed_at).not.toBeNull()
  })

  it("other tickets: the commit is not read (one more request only for a code_review branch)", async () => {
    const w = await ready()
    w.branches.set(BR, 1)
    w.branchShas.set(BR, A)
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.gh.getCommitAuthors).not.toHaveBeenCalled()
    expect(pushes(w)).toHaveLength(1)
  })
})
