import { describe, expect, it, vi } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { evMirrored as ev, HEAD, greenRun, openPull, pullPayload, pushPayload, world } from "./stubs/ticket-world"

/** SLOT-101 in progress after a push, with PR 1 linked. */
async function withPr() {
  const w = world()
  await w.start()
  await ev(w, "push", null, pushPayload("slot-101-fix"))
  await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
  w.pulls.set(1, openPull(1))
  return w
}

describe("reconcile: a newer PR of a linked ticket", () => {
  it("a newer open PR (opened was lost) takes over, read from its fresh state", async () => {
    const w = await withPr()
    w.pulls.set(2, openPull(2, { headRef: "slot-101-v2", headSha: "sha2" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 2, head_sha: "sha2" })
    expect(w.gh.getPull).toHaveBeenCalledWith(expect.anything(), 2)
  })

  it("found by the title when the branch has no code", async () => {
    const w = await withPr()
    w.pulls.set(2, openPull(2, { headRef: "other", title: "SLOT-101 again", headSha: "sha2" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pr_number).toBe(2)
  })

  it("an older open PR does not replace the linked one", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-fix"))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-101-fix", HEAD))
    w.pulls.set(5, openPull(5))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-old", headSha: "old" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 5, head_sha: HEAD })
  })

  it("a newer PR into another base, or from a fork, is not linked", async () => {
    const w = await withPr()
    w.pulls.set(2, openPull(2, { headRef: "slot-101-b", baseRef: "dev" }))
    w.pulls.set(3, openPull(3, { headRef: "slot-101-c", headRepoId: 555 }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pr_number).toBe(1)
  })
})

describe("reconcile: a push is found by the head sha of a branch", () => {
  const T0 = Date.parse("2027-01-11T14:00:00Z")
  const heads = (w: Awaited<ReturnType<typeof withPr>>) => w.byCode("SLOT-101").branch_heads
  async function filled() {
    const w = await withPr()
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-fix" })
    w.branches.set("slot-101-fix", 1)
    w.branchShas.set("slot-101-fix", "sha-1")
    await w.store.recordBranchHead(w.byCode("SLOT-101").id, "slot-101-fix", "sha-1", new Date(w.clock.now))
    return w
  }
  const pushes = (w: Awaited<ReturnType<typeof withPr>>) => w.activity.filter((a) => a.kind === "branch_pushed")

  it("a new branch with commits becomes the ticket branch and records a push", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-second", 2)
    await reconcile(w.deps, "u1")
    const t = w.byCode("SLOT-101")
    expect(t.branch).toBe("slot-101-second")
    expect(t.pushed_at).toBe(new Date(w.clock.now).toISOString())
    expect(pushes(w)).toHaveLength(2)
    expect(heads(w)).toEqual({ "slot-101-fix": "sha-1", "slot-101-second": "head-of-slot-101-second" })
  })

  it("a ticket in review is checked too: a push to a new branch is noticed", async () => {
    const w = await filled()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "in_review"
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-more", 1)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-more", status: "in_review", pushed_at: new Date(w.clock.now).toISOString() })
  })

  it("an old commit pushed late to a new branch is noticed: the sha is new for that branch", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-late", 1)
    w.branchShas.set("slot-101-late", "sha-1") // the very commit that slot-101-fix already has
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").branch).toBe("slot-101-late")
    expect(heads(w)["slot-101-late"]).toBe("sha-1")
  })

  it("new commits on the recorded branch update the push time once", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branchShas.set("slot-101-fix", "sha-2")
    await reconcile(w.deps, "u1")
    const first = w.byCode("SLOT-101").pushed_at
    expect(first).toBe(new Date(w.clock.now).toISOString())
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pushed_at).toBe(first)
  })

  it("two branches that changed at once: the ticket branch does not jump between them on repeated reconciles", async () => {
    const w = await filled()
    w.branches.set("slot-101-a", 1)
    w.branches.set("slot-101-b", 1)
    const seen: (string | null)[] = []
    for (let i = 0; i < 3; i++) {
      w.clock.now = T0 + (i + 1) * 3600_000
      await reconcile(w.deps, "u1")
      seen.push(w.byCode("SLOT-101").branch)
    }
    expect(seen).toEqual(["slot-101-b", "slot-101-b", "slot-101-b"]) // not the current branch among the changed: the last by name
    expect(pushes(w)).toHaveLength(2)
  })

  it("the current ticket branch stays when it is among the changed ones", async () => {
    const w = await filled()
    w.clock.now += 1000 // RL-25: an observation of the instant of the record is stale
    w.branchShas.set("slot-101-fix", "sha-2")
    w.branches.set("slot-101-zzz", 1)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").branch).toBe("slot-101-fix")
  })

  it("a branch without commits of its own and an unchanged branch change nothing, but the head is recorded", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-empty", 0)
    const before = { ...w.byCode("SLOT-101") }
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-fix", pushed_at: before.pushed_at })
    expect(heads(w)["slot-101-empty"]).toBe("head-of-slot-101-empty")
    w.clock.now += 61_000
    vi.mocked(w.gh.aheadBy).mockClear()
    await reconcile(w.deps, "u1")
    expect(w.gh.aheadBy).not.toHaveBeenCalled()
  })

  it("the push webhook records the head sha of the branch (`after`); the reconcile then sees nothing new", async () => {
    const w = await withPr()
    const sha = "b".repeat(40)
    w.branches.set("slot-101-hook", 1)
    w.branchShas.set("slot-101-hook", sha)
    await ev(w, "push", null, pushPayload("slot-101-hook", { after: sha }))
    expect(heads(w)["slot-101-hook"]).toBe(sha) // what GitHub says at the read (RL-25)
    w.clock.now += 3600_000
    const before = w.byCode("SLOT-101").pushed_at
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pushed_at).toBe(before)
  })

  it("a deleted branch drops its record: created again at the same commit it counts as a push", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.delete("slot-101-fix") // GitHub: the branch is gone (get a branch: 404)
    await ev(w, "push", null, { ref: "refs/heads/slot-101-fix", repository: { id: 900, full_name: "org/slotly-octo" }, deleted: true, after: "0".repeat(40) })
    expect(heads(w)).toEqual({})
    expect(w.byCode("SLOT-101").branch_obs["slot-101-fix"]).toMatchObject({ sha: null }) // the tombstone (RL-25)
    w.branches.set("slot-101-fix", 1)
    w.clock.now += 3600_000
    await reconcile(w.deps, "u1") // the branch is created again at sha-1, the commit it had before
    expect(w.byCode("SLOT-101").pushed_at).toBe(new Date(w.clock.now).toISOString())
    expect(heads(w)).toEqual({ "slot-101-fix": "sha-1" })
  })

  it("the webhook does not record a push without commits, a missing sha, or the zero sha of a deleted branch", async () => {
    const w = await withPr()
    await ev(w, "push", null, pushPayload("slot-101-x", { after: "c".repeat(40), commits: [] }))
    await ev(w, "push", null, pushPayload("slot-101-y"))
    await ev(w, "push", null, pushPayload("slot-101-z", { after: "0".repeat(40) }))
    expect(heads(w)).toEqual({})
  })
})

describe("reconcile: a grade run the webhook did not handle", () => {
  it("is counted by the reconcile (workflow_run answered 200 and then failed)", async () => {
    const w = await withPr()
    greenRun(w, "SLOT-101", HEAD, 77)
    expect(w.byCode("SLOT-101").attempts).toBe(0)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 1, last_run_id: 77, status: "in_review" })
  })
})
