import { describe, expect, it, vi } from "vitest"
import { processGradeRun, processMergedGradeRun } from "@/lib/tickets/grade"
import { reconcile } from "@/lib/tickets/reconcile"
import type { TestsResult } from "@/lib/tickets/types"
import { evMirrored as ev, HEAD, greenRun, openPull, passReport, pullPayload, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
const mergedPayload = (n: number, branch: string, sha: string) => pullPayload(n, branch, sha, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" })
const merged = (w: World, kind: "merged" | "sprint_done" | "merged_unpassed") => w.activity.filter((a) => a.kind === kind)
const loopOf = (w: World) => ({ run: w.sprintRuns.get("sr1")!, repo: { owner: "org", name: "slotly-octo" }, repoUrl: "https://github.com/org/slotly-octo", tickets: [] })

/** SLOT-101 and SLOT-102 done, SLOT-103 in progress with PR #3 at HEAD and a passing report: merging PR #3 ends the sprint. */
async function lastTicket() {
  const w = world()
  await w.start()
  for (const code of ["SLOT-101", "SLOT-102"]) w.ticketRuns.get(w.byCode(code).id)!.status = "done"
  const t = w.ticketRuns.get(w.byCode("SLOT-103").id)!
  t.status = "open"
  await ev(w, "pull_request", "opened", pullPayload(3, "slot-103-create-booking", HEAD))
  passReport(w, "SLOT-103", HEAD)
  return w
}
/** SLOT-101 in progress with PR #1 at HEAD. */
async function withPr() {
  const w = world()
  await w.start()
  await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD))
  return w
}

describe("closing a ticket is one transition", () => {
  it("two merges at once and a redelivery: one closing, one `merged` row, one `sprint_done`", async () => {
    const w = await lastTicket()
    const id = w.byCode("SLOT-103").id
    const input = { pr: 3, headSha: HEAD, mergedAt: "2027-01-12T10:00:00.000Z", repoUrl: "https://github.com/org/slotly-octo", observedAt: "2027-01-12T10:00:00Z" }
    const outcomes = await Promise.all([w.store.mergeTicket(id, input), w.store.mergeTicket(id, input)])
    expect(outcomes.filter((o) => o === "done")).toHaveLength(1)
    expect(outcomes.filter((o) => o === "already_done")).toHaveLength(1)
    await ev(w, "pull_request", "closed", mergedPayload(3, "slot-103-create-booking", HEAD))
    expect(merged(w, "merged")).toHaveLength(1)
    expect(merged(w, "sprint_done")).toHaveLength(1)
    expect(w.byCode("SLOT-103")).toMatchObject({ status: "done", merged_at: "2027-01-12T10:00:00.000Z" })
    expect(w.sprintRuns.get("sr1")).toMatchObject({ current_day: 3 })
    expect(w.sprintRuns.get("sr1")!.completed_at).not.toBeNull()
  })

  it("closing opens the next ticket and raises the day in the same transition", async () => {
    const w = await withPr()
    passReport(w, "SLOT-101", HEAD)
    await ev(w, "pull_request", "closed", mergedPayload(1, "slot-101-services-page", HEAD))
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
  })

  it("a report for another PR does not close the ticket, even with the same head", async () => {
    const w = await withPr()
    passReport(w, "SLOT-101", HEAD, 900, 7)
    await ev(w, "pull_request", "closed", mergedPayload(1, "slot-101-services-page", HEAD))
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", merged_pr_number: 1 })
    expect(merged(w, "merged_unpassed")).toHaveLength(1)
    expect(merged(w, "merged")).toHaveLength(0)
  })

  it("the call fails after the commit: the redelivery changes nothing, and the sprint is already settled", async () => {
    const w = await lastTicket()
    const real = w.store.mergeTicket
    vi.spyOn(w.store, "mergeTicket").mockImplementationOnce(async (id, input) => {
      await real(id, input)
      throw new Error("connection lost after commit")
    })
    await expect(ev(w, "pull_request", "closed", mergedPayload(3, "slot-103-create-booking", HEAD))).rejects.toThrow("connection lost")
    expect(w.byCode("SLOT-103").status).toBe("done")
    expect(w.sprintRuns.get("sr1")!.completed_at).not.toBeNull()
    await ev(w, "pull_request", "closed", mergedPayload(3, "slot-103-create-booking", HEAD))
    expect(merged(w, "merged")).toHaveLength(1)
    expect(merged(w, "sprint_done")).toHaveLength(1)
  })
})

describe("the reconcile settles the sprint", () => {
  it("done without advance (the next ticket is still locked): the reconcile opens it", async () => {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    expect(w.byCode("SLOT-102").status).toBe("locked")
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.byCode("SLOT-103").status).toBe("locked")
  })

  it("all done but the sprint is not completed (the call that completes it was lost): the reconcile completes it once", async () => {
    const w = world()
    await w.start()
    for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) w.ticketRuns.get(w.byCode(code).id)!.status = "done"
    await reconcile(w.deps, "u1")
    expect(w.sprintRuns.get("sr1")!.completed_at).not.toBeNull()
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(3)
    await w.store.settleSprint("sr1")
    expect(merged(w, "sprint_done")).toHaveLength(1)
  })
})

describe("a late result cannot undo a newer binding", () => {
  /** PR #1 merged without a pass (remembered), a green run for its head exists at GitHub. */
  async function mergedUnpassed() {
    const w = await withPr()
    await ev(w, "pull_request", "closed", mergedPayload(1, "slot-101-services-page", HEAD))
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 70)
    return w
  }

  it("a late pass of the merged PR, while a new PR is linked meanwhile (between the checks and the write): nothing changes", async () => {
    const w = await mergedUnpassed()
    const merges = await w.store.listUnpassedMerges("sr1")
    const zip = w.artifacts.get(70) as Uint8Array
    // The new PR is linked while the report is being downloaded: after the checks of the caller, before its write.
    vi.mocked(w.gh.downloadGradeArtifact).mockImplementationOnce(async () => {
      await w.store.linkPr(w.byCode("SLOT-101").id, { pr: 2, headSha: "newsha", base: "main", prBranch: "slot-101-services-page-2", observedAt: "2027-01-12T10:00:00Z", mode: "newer" })
      return zip
    })
    const out = await processMergedGradeRun(w.deps, loopOf(w), merges[0], { id: 70, attempt: 1, headSha: HEAD, headBranch: "slot-101-services-page", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null })
    expect(out).toBe("ignored")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: 2, head_sha: "newsha", merged_pr_number: null, merged_at: null, attempts: 0 })
    expect(merged(w, "merged")).toHaveLength(0)
    expect(w.byCode("SLOT-102").status).toBe("locked")
  })

  it("the late pass of the merged PR still closes the ticket when nothing was linked meanwhile", async () => {
    const w = await mergedUnpassed()
    const merges = await w.store.listUnpassedMerges("sr1")
    expect(await processMergedGradeRun(w.deps, loopOf(w), merges[0], { id: 70, attempt: 1, headSha: HEAD, headBranch: "slot-101-services-page", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null })).toBe("counted")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", pr_number: 1, merged_pr_number: null, attempts: 1 })
    expect(w.byCode("SLOT-101").tests_result).toMatchObject({ pr_number: 1, status: "passed" })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(merged(w, "merged")).toHaveLength(1)
  })

  it("a grade run of PR #1 that finishes while PR #2 is linked is not counted, and the result does not stick to PR #2", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1))
    greenRun(w, "SLOT-101", HEAD, 80)
    const zip = w.artifacts.get(80) as Uint8Array
    vi.mocked(w.gh.downloadGradeArtifact).mockImplementationOnce(async () => {
      await w.store.linkPr(w.byCode("SLOT-101").id, { pr: 2, headSha: "newsha", base: "main", prBranch: "b2", observedAt: "2027-01-12T10:00:00Z", mode: "newer" })
      return zip
    })
    const out = await processGradeRun(w.deps, { ...loopOf(w), tickets: await w.store.listTicketRuns("sr1") }, w.byCode("SLOT-101"), { id: 80, attempt: 1, headSha: HEAD, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null })
    expect(out).toBe("ignored")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 2, head_sha: "newsha", tests_result: null, attempts: 0, last_run_id: null })
  })
})

describe("what is written is checked at the moment of the write", () => {
  const result = (over: Partial<TestsResult> = {}): TestsResult => ({
    version: 1, status: "passed", error_kind: null, block_reason: null, passed: 1, total: 1, head_sha: HEAD, pr_number: 99, ticket: "SLOT-101",
    run: { id: 5, attempt: 1, url: null, completed_at: "2027-01-12T09:00:00Z" }, criteria: [], ...over,
  })
  const input = (over: Record<string, unknown> = {}) => ({ pr: 1, headSha: HEAD, runId: 5, attempt: 1, result: result(), nextStatus: "in_review" as const, ...over })

  it("a run for another PR or another head than the linked one is not counted", async () => {
    const w = await withPr()
    const id = w.byCode("SLOT-101").id
    expect(await w.store.applyTestRun(id, input({ pr: 2 }))).toBe("stale")
    expect(await w.store.applyTestRun(id, input({ headSha: "other" }))).toBe("stale")
    expect(w.byCode("SLOT-101")).toMatchObject({ tests_result: null, attempts: 0, status: "in_progress" })
  })

  it("a counted run carries the PR number of the call, not the one in the result", async () => {
    const w = await withPr()
    expect(await w.store.applyTestRun(w.byCode("SLOT-101").id, input())).toBe("applied")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_review", attempts: 1, tests_result: { pr_number: 1, head_sha: HEAD } })
  })

  it("a PR into a branch other than main is not linked (event and store)", async () => {
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD, "Work", { base: { ref: "develop" } }))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: null, status: "open" })
    expect(await w.store.linkPr(w.byCode("SLOT-101").id, { pr: 1, headSha: HEAD, base: "develop", prBranch: "x", observedAt: "2027-01-12T10:00:00Z" })).toMatchObject({ linked: false })
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
  })

  it("a new head takes in_review back to in_progress; the same head does not", async () => {
    const w = await withPr()
    const id = w.byCode("SLOT-101").id
    await w.store.applyTestRun(id, input())
    expect(await w.store.linkPr(id, { pr: 1, headSha: HEAD, base: "main", prBranch: "x", observedAt: "2027-01-12T10:00:00Z" })).toMatchObject({ linked: true, previous_pr: 1, head_changed: false })
    expect(w.byCode("SLOT-101").status).toBe("in_review")
    expect(await w.store.linkPr(id, { pr: 1, headSha: "newer", base: "main", prBranch: "x", observedAt: "2027-01-12T10:05:00Z" })).toMatchObject({ linked: true, head_changed: true })
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })
})
