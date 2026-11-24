import { describe, expect, it, vi } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { ev, openPull, pullPayload, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
type PullOver = Parameters<typeof openPull>[1]

const SHA1 = "1111111111111111111111111111111111111111"
const SHA2 = "2222222222222222222222222222222222222222"
const BRANCH = "slot-101-services-page"
const at = (second: number) => new Date(Date.parse("2027-01-12T10:00:00Z") + second * 1000).toISOString()
const snap = (over: PullOver = {}) => openPull(1, { headRef: BRANCH, ...over })
const t101 = (w: World) => w.byCode("SLOT-101")
const signal = (w: World, action: string, sha: string) => ev(w, "pull_request", action, pullPayload(1, BRANCH, sha))

/** The handler's next reads of GitHub return exactly these snapshots, in order (what each of two concurrent handlers read earlier). */
const reads = (w: World, ...snapshots: ReturnType<typeof snap>[]) => {
  for (const s of snapshots) vi.mocked(w.gh.getPull).mockResolvedValueOnce(s)
}
const started = async () => {
  const w = world()
  await w.start()
  return w
}

describe("two handlers of one PR: the older snapshot never overwrites the newer one", () => {
  it("race 1: a snapshot with sha1 (t1) written after the one with sha2 (t2) leaves sha2", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "opened", SHA1)
    reads(w, snap({ headSha: SHA2, updatedAt: at(3) })) // handler B read the newer state and wrote first
    await signal(w, "synchronize", SHA2)
    reads(w, snap({ headSha: SHA1, updatedAt: at(2) })) // handler A read earlier, writes last
    await signal(w, "synchronize", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("race 2: a closed snapshot (t1) written after reopened + link (t2) leaves the PR linked", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(0) }))
    await signal(w, "opened", SHA1)
    reads(w, snap({ headSha: SHA1, updatedAt: at(2) })) // reopened
    await signal(w, "reopened", SHA1)
    reads(w, snap({ headSha: SHA1, state: "closed", updatedAt: at(1) }))
    await signal(w, "closed", SHA1)
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: 1, head_sha: SHA1 })
  })

  it("race 2, reverse: an open snapshot (t1) written after the unlink by closed (t2) does not bind the PR again", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(0) }))
    await signal(w, "opened", SHA1)
    reads(w, snap({ headSha: SHA1, state: "closed", updatedAt: at(2) }))
    await signal(w, "closed", SHA1)
    expect(t101(w).pr_number).toBeNull()
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "synchronize", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: null, head_sha: null })
    reads(w, snap({ headSha: SHA1, updatedAt: at(3) })) // really reopened later: binds
    await signal(w, "reopened", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: 1 })
  })

  it("an old open snapshot after a merge does not bind the merged PR again", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(0) }))
    await signal(w, "opened", SHA1)
    reads(w, snap({ headSha: SHA1, state: "closed", merged: true, mergedAt: at(5), updatedAt: at(5) }))
    await signal(w, "closed", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: null, merged_pr_number: 1 })
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "synchronize", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: null, merged_pr_number: 1 })
  })
})

describe("the same second, another state: read again and repeat", () => {
  it("the fresh read decides: the second read is newer, the head follows it", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "opened", SHA1)
    w.pulls.set(1, snap({ headSha: SHA2, updatedAt: at(2) }))
    reads(w, snap({ headSha: SHA2, updatedAt: at(1) })) // same second as recorded, other sha: conflict
    vi.mocked(w.gh.getPull).mockClear()
    await signal(w, "synchronize", SHA2)
    expect(w.gh.getPull).toHaveBeenCalledTimes(2) // the first read and one re-read
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("an old snapshot of the same second: the re-read finds the recorded state, nothing changes", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA2, updatedAt: at(1) }))
    await signal(w, "opened", SHA2)
    w.pulls.set(1, snap({ headSha: SHA2, updatedAt: at(1) }))
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) })) // the stale one of the same second
    await signal(w, "synchronize", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("the same second, another head after the re-read: the re-read writes (nothing waits for ever)", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "opened", SHA1)
    w.pulls.set(1, snap({ headSha: SHA2, updatedAt: at(1) })) // GitHub itself holds sha2 in that second
    vi.mocked(w.gh.getPull).mockClear()
    await signal(w, "synchronize", SHA2)
    expect(w.gh.getPull).toHaveBeenCalledTimes(2) // the first read and one re-read
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("an older snapshot is stale even on a re-read", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA2, updatedAt: at(5) }))
    await signal(w, "opened", SHA2)
    w.pulls.set(1, snap({ headSha: SHA1, updatedAt: at(3) }))
    await signal(w, "synchronize", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("reconcile: a re-read that shows the PR closed does not link it, it unlinks it", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(1) }))
    await signal(w, "opened", SHA1)
    w.pulls.set(1, snap({ headSha: SHA1, state: "closed", updatedAt: at(2) }))
    reads(w, snap({ headSha: SHA2, updatedAt: at(1) })) // first read: open, another head in the same second -> conflict
    await reconcile(w.deps, "u1")
    expect(t101(w)).toMatchObject({ pr_number: null, head_sha: null })
  })
})

describe("an open snapshot of the second of a closed or merged record", () => {
  it("open@T after closed@T of the same PR: conflict, re-read shows closed, not bound", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(0) }))
    await signal(w, "opened", SHA1)
    reads(w, snap({ headSha: SHA1, state: "closed", updatedAt: at(2) }))
    await signal(w, "closed", SHA1)
    w.pulls.set(1, snap({ headSha: SHA1, state: "closed", updatedAt: at(2) })) // GitHub: closed
    vi.mocked(w.gh.getPull).mockClear()
    reads(w, snap({ headSha: SHA1, updatedAt: at(2) })) // the open snapshot of the very same second
    await signal(w, "synchronize", SHA1)
    expect(w.gh.getPull).toHaveBeenCalledTimes(2)
    expect(t101(w)).toMatchObject({ pr_number: null, head_sha: null })
  })

  it("open@T after merged@T: nothing is bound, merged_* stay", async () => {
    const w = await started()
    reads(w, snap({ headSha: SHA1, updatedAt: at(0) }))
    await signal(w, "opened", SHA1)
    const merged = snap({ headSha: SHA1, state: "closed", merged: true, mergedAt: at(2), updatedAt: at(2) })
    reads(w, merged)
    await signal(w, "closed", SHA1)
    expect(t101(w)).toMatchObject({ pr_number: null, merged_pr_number: 1, merged_head_sha: SHA1 })
    w.pulls.set(1, merged)
    vi.mocked(w.gh.getPull).mockClear()
    reads(w, snap({ headSha: SHA1, updatedAt: at(2) }))
    await signal(w, "synchronize", SHA1)
    expect(w.gh.getPull).toHaveBeenCalledTimes(2)
    expect(t101(w)).toMatchObject({ pr_number: null, merged_pr_number: 1, merged_head_sha: SHA1 })
  })
})

describe("observations are kept per PR", () => {
  it("PR5 closed, PR6 linked and closed, then a late open snapshot of PR5 does not bind the closed PR5", async () => {
    const w = await started()
    const pr = (n: number, over: PullOver) => openPull(n, { headRef: `slot-101-pr-${n}`, ...over })
    const deliver = async (n: number, action: string, over: PullOver) => {
      vi.mocked(w.gh.getPull).mockResolvedValueOnce(pr(n, over))
      await ev(w, "pull_request", action, pullPayload(n, `slot-101-pr-${n}`, SHA1))
    }
    await deliver(5, "opened", { headSha: SHA1, updatedAt: at(1) })
    await deliver(5, "closed", { headSha: SHA1, state: "closed", updatedAt: at(3) })
    expect(t101(w).pr_number).toBeNull()
    await deliver(6, "opened", { headSha: SHA1, updatedAt: at(4) })
    expect(t101(w).pr_number).toBe(6)
    await deliver(6, "closed", { headSha: SHA1, state: "closed", updatedAt: at(6) })
    expect(t101(w).pr_number).toBeNull()
    await deliver(5, "synchronize", { headSha: SHA1, updatedAt: at(2) }) // late: older than PR5's own closed record
    expect(t101(w)).toMatchObject({ pr_number: null, head_sha: null })
  })
})

describe("reconcile: the day lags behind the done tickets", () => {
  it("raises current_day when a ticket is done and the next one is open already (older code failed before the day)", async () => {
    const w = await started()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.sprintRuns.get("sr1")!.current_day = 1
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
  })
})
