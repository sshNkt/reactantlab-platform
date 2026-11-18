import { describe, expect, it } from "vitest"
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

describe("reconcile: a push to a new branch when the steps are filled", () => {
  const T0 = Date.parse("2027-01-11T14:00:00Z")
  async function filled() {
    const w = await withPr()
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-fix" })
    expect(w.byCode("SLOT-101").branch_pushed_at).not.toBeNull()
    expect(w.byCode("SLOT-101").pushed_at).not.toBeNull()
    w.branches.set("slot-101-fix", 1)
    w.branchDates.set("slot-101-fix", new Date(T0 - 60_000).toISOString())
    return w
  }

  it("a newer branch with commits becomes the ticket branch and records a push", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-second", 2)
    w.branchDates.set("slot-101-second", new Date(T0 + 1800_000).toISOString())
    await reconcile(w.deps, "u1")
    const t = w.byCode("SLOT-101")
    expect(t.branch).toBe("slot-101-second")
    expect(t.pushed_at).toBe(new Date(w.clock.now).toISOString())
    expect(w.activity.filter((a) => a.kind === "branch_pushed")).toHaveLength(2)
  })

  it("a commit dated in the future does not record a push on every reconcile, and two such branches do not make the branch jump", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-future-a", 1)
    w.branches.set("slot-101-future-b", 1)
    w.branchDates.set("slot-101-future-a", new Date(w.clock.now + 86_400_000).toISOString())
    w.branchDates.set("slot-101-future-b", new Date(w.clock.now + 2 * 86_400_000).toISOString())
    const before = { ...w.byCode("SLOT-101") }
    await reconcile(w.deps, "u1")
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: before.branch, pushed_at: before.pushed_at })
    expect(w.activity.filter((a) => a.kind === "branch_pushed")).toHaveLength(1)
  })

  it("an older branch, a branch without commits and the recorded one change nothing", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branches.set("slot-101-old", 3)
    w.branchDates.set("slot-101-old", new Date(T0 - 3600_000).toISOString())
    w.branches.set("slot-101-empty", 0)
    w.branchDates.set("slot-101-empty", new Date(T0 + 1800_000).toISOString())
    const before = { ...w.byCode("SLOT-101") }
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ branch: "slot-101-fix", pushed_at: before.pushed_at })
  })

  it("new commits on the recorded branch update the push time once", async () => {
    const w = await filled()
    w.clock.now = T0 + 3600_000
    w.branchDates.set("slot-101-fix", new Date(T0 + 1800_000).toISOString())
    await reconcile(w.deps, "u1")
    const first = w.byCode("SLOT-101").pushed_at
    expect(first).toBe(new Date(w.clock.now).toISOString())
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pushed_at).toBe(first)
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
