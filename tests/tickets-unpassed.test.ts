import { describe, expect, it, vi } from "vitest"
import { feedEvent } from "@/lib/dashboard/feed"
import { stepsOf, testsStateOf } from "@/lib/dashboard/ticket-view"
import { reconcile } from "@/lib/tickets/reconcile"
import type { TestsResult } from "@/lib/tickets/types"
import { evMirrored as ev, HEAD, greenRun, openPull, passReport, pullPayload, fixture, pushPayload, reportZip, workflowPayload, withRun, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
const mergedPayload = (n: number, branch: string, sha: string) => pullPayload(n, branch, sha, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" })

/** SLOT-101 in progress with PR #1 at HEAD. */
async function withPr() {
  const w = world()
  await w.start()
  await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD))
  return w
}
const setReport = (w: World, over: Partial<TestsResult>) => {
  passReport(w, "SLOT-101", HEAD)
  const t = w.ticketRuns.get(w.byCode("SLOT-101").id)!
  t.tests_result = { ...t.tests_result!, ...over }
}
const mergePr = (w: World, sha = HEAD) => ev(w, "pull_request", "closed", mergedPayload(1, "slot-101-services-page", sha))

describe("merged without a passing report", () => {
  const cases: Array<[string, (w: World) => void]> = [
    ["no report at all", () => undefined],
    ["failed", (w) => setReport(w, { status: "failed", passed: 1, total: 3 })],
    ["error no_report", (w) => setReport(w, { status: "error", error_kind: "no_report", passed: 0, total: 0 })],
    ["error build_failed", (w) => setReport(w, { status: "error", error_kind: "build_failed", passed: 0, total: 0 })],
    ["blocked", (w) => setReport(w, { status: "error", block_reason: "tests_or_ci_modified", passed: 0, total: 0 })],
    ["passed, but for another head", (w) => setReport(w, { head_sha: "older" })],
  ]
  it.each(cases)("%s: the ticket stays in progress, the next one stays locked, the day does not grow", async (_name, arrange) => {
    const w = await withPr()
    arrange(w)
    await mergePr(w)
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: null, head_sha: null, merged_at: null })
    expect(w.byCode("SLOT-102").status).toBe("locked")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(1)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(0)
    const row = w.activity.find((a) => a.kind === "merged_unpassed")!
    expect(row.params).toEqual({ pr: 1, ticket: "SLOT-101", head_sha: HEAD })
    expect(feedEvent({ id: "x", kind: row.kind, params: row.params, url: row.url, created_at: "2027-01-12T10:00:00Z" })).toMatchObject({
      text: "PR #1 merged without passing tests",
      href: "/app/ticket?ticket=SLOT-101",
    })
  })

  it("a repeated merge event adds no second feed line", async () => {
    const w = await withPr()
    await mergePr(w)
    await mergePr(w)
    expect(w.activity.filter((a) => a.kind === "merged_unpassed")).toHaveLength(1)
  })

  it("a passing report for the merged head closes the ticket as before", async () => {
    const w = await withPr()
    passReport(w, "SLOT-101", HEAD)
    await mergePr(w)
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged_unpassed")).toHaveLength(0)
  })

  it.each([
    ["error no_report", { status: "error", error_kind: "no_report", passed: 0, total: 0 }],
    ["failed", { status: "failed", passed: 1, total: 3 }],
    ["blocked", { status: "error", block_reason: "tests_or_ci_modified", passed: 0, total: 0 }],
  ] as Array<[string, Partial<TestsResult>]>)("after the merge the Tests step stays red for a %s report, Merge is not ticked, until a new PR is linked", async (_n, over) => {
    const w = await withPr()
    setReport(w, over)
    await mergePr(w)
    const steps = () => stepsOf({ ...w.byCode("SLOT-101"), read_at: "x", branch_pushed_at: "x", pushed_at: "x" }).map((s) => s.state)
    expect(w.byCode("SLOT-101")).toMatchObject({ merged_head_sha: HEAD, merged_pr_number: 1, pr_number: null })
    expect(steps()[4]).toBe("failed")
    expect(steps()[5]).toBe("todo")
    // a new PR makes the merged one history: its report is no longer shown, Tests is not ticked
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    expect(w.byCode("SLOT-101")).toMatchObject({ merged_head_sha: null, merged_pr_number: null, pr_number: 2 })
    expect(steps()[4]).not.toBe("failed")
    expect(steps()[4]).not.toBe("done")
  })

  it("a merge without any report for its head still makes the Tests step red, until a new PR is linked", async () => {
    const w = await withPr()
    await mergePr(w)
    const steps = () => stepsOf({ ...w.byCode("SLOT-101"), read_at: "x", branch_pushed_at: "x", pushed_at: "x" }).map((s) => s.state)
    expect(w.byCode("SLOT-101").tests_result).toBeNull()
    expect(steps()[4]).toBe("failed")
    expect(steps()[5]).toBe("todo")
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    expect(steps()[4]).not.toBe("failed")
  })

  it("an old PR that was replaced by a newer one and is merged afterwards is ignored; the ticket stays in work", async () => {
    const w = await withPr()
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    passReport(w, "SLOT-101", HEAD)
    await mergePr(w)
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: 2, head_sha: "newsha" })
    expect(w.activity.filter((a) => a.kind === "merged" || a.kind === "merged_unpassed")).toHaveLength(0)
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(1)
  })

  it("a new PR on another branch of the same ticket is linked afterwards", async () => {
    const w = await withPr()
    await mergePr(w)
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 2, head_sha: "newsha", status: "in_progress" })
  })
})

describe("a passing run that arrives after the merge", () => {
  async function mergedUnpassed() {
    const w = await withPr()
    await mergePr(w)
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 70)
    return w
  }

  it("the reconcile closes the ticket: done, next open, day, feed", async () => {
    const w = await mergedUnpassed()
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", pr_number: 1, attempts: 1 })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
    // a second reconcile changes nothing
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
  })

  it("the late pass is found by the ticket run (merged_head_sha), not by the feed; done clears it", async () => {
    const w = await mergedUnpassed()
    w.activity.length = 0
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", merged_head_sha: null, merged_pr_number: null })
  })

  it("the workflow_run event closes the ticket (the PR is already closed: merged + same head is the rule)", async () => {
    const w = await mergedUnpassed()
    await ev(w, "workflow_run", "completed", workflowPayload(70, { conclusion: "success", head_sha: HEAD, head_branch: "slot-101-services-page", pull_requests: [] }))
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
  })

  it("a run of another head, a fork run, and a PR with changed tests do not close it", async () => {
    const w = await mergedUnpassed()
    await ev(w, "workflow_run", "completed", workflowPayload(71, { head_sha: "other", head_branch: "slot-101-x" }))
    await ev(w, "workflow_run", "completed", workflowPayload(70, { head_repository: { id: 555 } }))
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
    w.files.set(1, ["tests/api/a.test.ts"])
    await ev(w, "workflow_run", "completed", workflowPayload(70, { head_sha: HEAD }))
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })

  it("a PR that GitHub does not report as merged does not close it", async () => {
    const w = await mergedUnpassed()
    w.pulls.set(1, openPull(1, { state: "closed", merged: false }))
    await ev(w, "workflow_run", "completed", workflowPayload(70, { head_sha: HEAD }))
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })

  it("a late pass after a new PR was linked does not close the ticket: the merged PR is history", async () => {
    const w = await mergedUnpassed()
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    await reconcile(w.deps, "u1")
    await ev(w, "workflow_run", "completed", workflowPayload(70, { conclusion: "success", head_sha: HEAD, head_branch: "slot-101-services-page", pull_requests: [] }))
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: 2, head_sha: "newsha", merged_head_sha: null })
    expect(w.byCode("SLOT-102").status).toBe("locked")
    expect(w.activity.filter((x) => x.kind === "merged")).toHaveLength(0)
  })

  it("a stale record (the ticket run no longer remembers this merge) is ignored by processMergedGradeRun", async () => {
    const w = await mergedUnpassed()
    const merges = await w.store.listUnpassedMerges("sr1")
    const t = w.ticketRuns.get(w.byCode("SLOT-101").id)!
    t.merged_head_sha = null
    t.merged_pr_number = null
    const { processMergedGradeRun } = await import("@/lib/tickets/grade")
    const loop = { run: w.sprintRuns.get("sr1")!, repo: { owner: "org", name: "slotly-octo" }, repoUrl: "", tickets: [] }
    expect(await processMergedGradeRun(w.deps, loop, merges[0], { id: 70, attempt: 1, headSha: HEAD, headBranch: "slot-101-services-page", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null })).toBe("ignored")
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
  })

  it("the reconcile does not link and unlink the remembered merged PR again on every cycle", async () => {
    const w = await mergedUnpassed()
    w.runs.delete(HEAD) // no finished run yet
    const link = vi.spyOn(w.store, "linkPr")
    await reconcile(w.deps, "u1")
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(link).not.toHaveBeenCalled()
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: null })
    // a new PR stays linked across reconciles
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "newsha"))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "newsha" }))
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 2, head_sha: "newsha" })
  })

  it("a red late run leaves the ticket as it is", async () => {
    const w = await mergedUnpassed()
    const zip = w.artifacts.get(70) as Uint8Array
    expect(zip).toBeTruthy()
    w.artifacts.set(70, null) // no report: not a pass
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
    expect(w.byCode("SLOT-101").attempts).toBe(0)
  })
})

describe("a closed PR without merge", () => {
  it("gives the ticket to the remaining open PR of the same ticket (the highest number)", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page" }))
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "s2" }))
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-services-page-3", "s3"))
    w.pulls.set(3, openPull(3, { headRef: "slot-101-services-page-3", headSha: "s3" }))
    w.pulls.set(4, openPull(4, { headRef: "slot-102-other", headSha: "s4" }))
    w.pulls.set(5, openPull(5, { headRef: "slot-101-fork", headSha: "s5", headRepoId: 555 }))
    w.pulls.set(3, openPull(3, { headRef: "slot-101-services-page-3", headSha: "s3", state: "closed" }))
    vi.mocked(w.gh.getPull).mockClear()
    await ev(w, "pull_request", "closed", pullPayload(3, "slot-101-services-page-3", "s3"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 2, head_sha: "s2", status: "in_progress" })
    // PR #2 was recorded earlier under the same second (displaced by #3): the first bind is a same-time conflict, one re-read binds it.
    expect(vi.mocked(w.gh.getPull).mock.calls.map((c) => c[1])).toEqual([3, 2])
  })

  it("leaves the ticket without a PR when no other open PR of it exists", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed" }))
    w.pulls.set(4, openPull(4, { headRef: "slot-102-other", headSha: "s4" }))
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-services-page", HEAD))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: null, status: "in_progress" })
  })

  it("does not take a merged-without-passing PR back", async () => {
    const w = await withPr()
    await mergePr(w)
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true }))
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "s2", state: "closed" }))
    await ev(w, "pull_request", "closed", pullPayload(2, "slot-101-services-page-2", "s2"))
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
  })

  it("the reconcile does the same when it finds the linked PR closed", async () => {
    const w = await withPr()
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page" }))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "s2", state: "closed" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 1, head_sha: HEAD })
  })
})

describe("the reconcile finds the branch of a ticket", () => {
  it("marks Branch and Push once for a branch with commits outside main", async () => {
    const w = world()
    await w.start()
    w.branches.set("main", 0)
    w.branches.set("slot-101-services-page", 2)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", branch: "slot-101-services-page" })
    expect(w.byCode("SLOT-101").branch_pushed_at).not.toBeNull()
    expect(w.byCode("SLOT-101").pushed_at).not.toBeNull()
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    await ev(w, "push", null, pushPayload("slot-101-services-page"))
    expect(w.activity.filter((a) => a.kind === "branch_pushed")).toHaveLength(1)
  })

  it("does not mark a branch without commits of its own, a branch of a locked ticket, or an unsafe name", async () => {
    const w = world()
    await w.start()
    w.branches.set("slot-101-services-page", 0)
    w.branches.set("slot-102-free-slots", 3)
    w.branches.set("slot-101-bad name", 3)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "open", branch: null, branch_pushed_at: null, pushed_at: null })
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "locked", branch: null })
    expect(w.activity.filter((a) => a.kind === "branch_pushed")).toHaveLength(0)
  })

  it("a ticket with Branch and Push filled is still checked for a newer push, but no branch is compared when none has the ticket code", async () => {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.branch_pushed_at = "2027-01-11T14:01:00Z"
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.pushed_at = "2027-01-11T14:02:00Z"
    await reconcile(w.deps, "u1")
    expect(w.gh.listBranches).toHaveBeenCalled()
    expect(w.gh.aheadBy).not.toHaveBeenCalled()
  })
})


describe("second live run fixes", () => {
  it("PR #1 merged without passing, then PR #2 merged without passing: the reconcile keeps the record of #2", async () => {
    const w = await withPr()
    await mergePr(w)
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    await ev(w, "pull_request", "closed", mergedPayload(2, "slot-101-services-page-2", "s2"))
    expect(w.byCode("SLOT-101")).toMatchObject({ merged_pr_number: 2, merged_head_sha: "s2", pr_number: null })
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "s2", state: "closed", merged: true, mergedAt: "2027-01-12T11:00:00Z" }))
    const link = vi.spyOn(w.store, "linkPr")
    await reconcile(w.deps, "u1")
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(link).not.toHaveBeenCalled()
    expect(w.byCode("SLOT-101")).toMatchObject({ merged_pr_number: 2, merged_head_sha: "s2", pr_number: null, status: "in_progress" })
  })

  it("an older merged PR never replaces the record of a newer one, even if it is linked at that moment", async () => {
    const w = await withPr()
    const t = w.ticketRuns.get(w.byCode("SLOT-101").id)!
    t.merged_pr_number = 2
    t.merged_head_sha = "s2"
    await mergePr(w)
    expect(w.byCode("SLOT-101")).toMatchObject({ merged_pr_number: 2, merged_head_sha: "s2", pr_number: null })
  })

  it("a run started by push on the PR head is ignored: no report, the ticket shows Running", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page" }))
    await ev(w, "workflow_run", "completed", workflowPayload(60, { event: "push", head_sha: HEAD, head_branch: "slot-101-services-page", pull_requests: [] }))
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 0, tests_result: null, last_run_id: null })
    expect(testsStateOf(w.byCode("SLOT-101"))).toBe("running")
    expect(w.gh.downloadGradeArtifact).not.toHaveBeenCalled()
    // the pull_request run is the one that counts
    greenRun(w, "SLOT-101", HEAD, 61)
    await ev(w, "workflow_run", "completed", workflowPayload(61, { head_sha: HEAD, head_branch: "slot-101-services-page", pull_requests: [] }))
    expect(w.byCode("SLOT-101").attempts).toBe(1)
  })

  it("the reconcile asks only for pull_request runs and drops a push run that slips through", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page" }))
    greenRun(w, "SLOT-101", HEAD, 62)
    w.runs.set(HEAD, [{ ...w.runs.get(HEAD)![0], event: "push" }])
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").attempts).toBe(0)
    expect(testsStateOf(w.byCode("SLOT-101"))).toBe("running")
  })

  it("a stale report of an older head never shows as the result of the current head (Running)", () => {
    const stale = { head_sha: "h-old", tests_result: { status: "error", error_kind: "no_report", head_sha: "h-new-not", block_reason: null } as unknown as TestsResult, pr_number: 4, status: "in_progress" as const }
    expect(testsStateOf(stale)).toBe("running")
  })

  it("the PR block branch is the head branch of the PR: written on link and rebind, cleared on unlink and merge without pass", async () => {
    const w = await withPr()
    expect(w.byCode("SLOT-101").pr_branch).toBe("slot-101-services-page")
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    expect(w.byCode("SLOT-101").pr_branch).toBe("slot-101-services-page-2")
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed" })) // #1 is closed at GitHub: nothing to rebind to
    await ev(w, "pull_request", "closed", pullPayload(2, "slot-101-services-page-2", "s2"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: null, pr_branch: null })
    await ev(w, "pull_request", "opened", pullPayload(3, "slot-101-services-page-3", "s3"))
    expect(w.byCode("SLOT-101").pr_branch).toBe("slot-101-services-page-3")
    await ev(w, "pull_request", "closed", mergedPayload(3, "slot-101-services-page-3", "s3"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: null, pr_branch: null })
  })

  it("the rebind after a close writes the branch of the remaining PR", async () => {
    const w = await withPr()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page" }))
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-101-services-page-2", "s2"))
    w.pulls.set(2, openPull(2, { headRef: "slot-101-services-page-2", headSha: "s2", state: "closed" }))
    vi.mocked(w.gh.getPull).mockClear()
    await ev(w, "pull_request", "closed", pullPayload(2, "slot-101-services-page-2", "s2"))
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 1, pr_branch: "slot-101-services-page" })
    expect(vi.mocked(w.gh.getPull).mock.calls.map((c) => c[1])).toEqual([2, 1])
  })

  it("logs why a PR was linked: branch, title, only-open (no payload)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const byBranch = await withPr()
    expect(info.mock.calls.flat().join("\n")).toContain("linked PR #1 to SLOT-101 by branch")
    info.mockClear()
    const w = world()
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(7, "nktdev22-patch-1", "t1", "SLOT-101 fix"))
    expect(info.mock.calls.flat().join("\n")).toContain("linked PR #7 to SLOT-101 by title")
    info.mockClear()
    const o = world()
    await o.start()
    o.pulls.set(9, openPull(9, { headRef: "patch-2", title: "fix" }))
    await ev(o, "pull_request", "opened", pullPayload(9, "patch-2", "t2", "fix"))
    expect(info.mock.calls.flat().join("\n")).toContain("linked PR #9 to SLOT-101 by only-open")
    void byBranch
    info.mockRestore()
  })
})

describe("a late pass needs the merged PR in the report of the run", () => {
  async function merged() {
    const w = await withPr()
    await mergePr(w)
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 70, 1)
    return w
  }
  const hook = (w: Awaited<ReturnType<typeof merged>>) => ev(w, "workflow_run", "completed", workflowPayload(70, { conclusion: "success", head_sha: HEAD, head_branch: "slot-101-services-page", pull_requests: [] }))
  const rewrite = (w: Awaited<ReturnType<typeof merged>>, pr: number, over: Record<string, unknown> = {}) => {
    const base = fixture("passed.json")
    const report = withRun({ ...base, ticket: "SLOT-101" }, 70, 1, pr, over)
    w.artifacts.set(70, reportZip(report))
  }

  it("with an empty workflow_run.pull_requests (after the merge) the webhook closes the ticket by the report", async () => {
    const w = await merged()
    await hook(w)
    expect(w.byCode("SLOT-101").status).toBe("done")
  })

  it("another PR number or base_ref other than main in the report: not counted", async () => {
    for (const [pr, over] of [[9, {}], [1, { base_ref: "dev" }]] as const) {
      const w = await merged()
      rewrite(w, pr, over)
      await hook(w)
      expect(w.byCode("SLOT-101").status).toBe("in_progress")
    }
  })

  it("the reconcile closes the ticket by the report, and skips a run of another PR with the same commit", async () => {
    const w = await merged()
    const right = w.runs.get(HEAD)![0]
    w.runs.set(HEAD, [{ ...right, id: 71 }, right])
    w.artifacts.set(71, reportZip(withRun({ ...fixture("passed.json"), ticket: "SLOT-101" }, 71, 1, 9)))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("done")
  })
  it("the reconcile skips a newer run without a report and closes the ticket by the older valid pass", async () => {
    const w = await merged()
    const right = w.runs.get(HEAD)![0]
    w.runs.set(HEAD, [{ ...right, id: 71 }, right])
    w.artifacts.set(71, null)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("done")
  })

})
