import { describe, expect, it, vi } from "vitest"
import { RECONCILE_THROTTLE_SECONDS, reconcile } from "@/lib/tickets/reconcile"
import { evMirrored as ev, HEAD, REPO, fixture, greenRun, openPull, passReport, pullPayload, pushPayload, reportZip, withRun, world } from "./stubs/ticket-world"
import type { PullInfo } from "@/lib/tickets/github"

const pull = (n: number, over: Partial<PullInfo> = {}): PullInfo => openPull(n, over)

/** SLOT-101 in progress after a push (no PR yet). */
async function inProgress() {
  const w = world()
  await w.start()
  await ev(w, "push", null, pushPayload("slot-101-fix"))
  return w
}

describe("reconcile: throttle and scope", () => {
  it("runs at most once per 60 seconds", async () => {
    const w = await inProgress()
    w.pulls.set(1, pull(1))
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: false })
    w.clock.now += (RECONCILE_THROTTLE_SECONDS - 1) * 1000
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: false })
    w.clock.now += 2000
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
  })

  it("two simultaneous calls reconcile once", async () => {
    const w = await inProgress()
    const [a, b] = await Promise.all([reconcile(w.deps, "u1"), reconcile(w.deps, "u1")])
    expect([a.ran, b.ran].sort()).toEqual([false, true])
  })

  it("asks GitHub for a ticket in work without a PR, and does nothing when there is no PR", async () => {
    const w = world()
    await w.start()
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(w.gh.listRecentPulls).toHaveBeenCalledTimes(1)
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "open", pr_number: null })
  })

  it("does not ask GitHub when no ticket is in work (all done); it only settles the sprint", async () => {
    const w = world()
    await w.start()
    for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) w.ticketRuns.get(w.byCode(code).id)!.status = "done"
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(w.gh.listRecentPulls).not.toHaveBeenCalled()
    expect(w.gh.getPull).not.toHaveBeenCalled()
    expect(w.sprintRuns.get("sr1")!.completed_at).not.toBeNull()
    // settled: nothing left to do, the sprint is completed and no longer active
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: false })
  })

  it("does nothing for a user without a run", async () => {
    const w = world()
    expect(await reconcile(w.deps, "nobody")).toEqual({ ran: false })
  })
})

describe("reconcile: repairs lost events", () => {
  it("a merged PR without the webhook closes the ticket like the webhook does", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    passReport(w, "SLOT-101", HEAD)
    w.pulls.set(1, pull(1, { state: "closed", merged: true, mergedAt: "2027-01-12T09:00:00Z" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", merged_at: "2027-01-12T09:00:00Z" })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    // the webhook arriving later changes nothing
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-fix", HEAD, "Work", { merged: true }))
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
  })

  it("an open ticket without a PR gets its open PR linked (no push event seen)", async () => {
    const w = world()
    await w.start()
    w.pulls.set(3, pull(3, { headRef: "slot-101-fix" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 3, head_sha: HEAD, status: "in_progress" })
    expect(w.activity.filter((a) => a.kind === "pr_opened")).toHaveLength(1)
  })

  it("a merged PR whose opened and closed events were lost is linked and closes the ticket like the webhook", async () => {
    const w = await inProgress()
    w.pulls.set(4, pull(4, { headRef: "slot-101-fix", state: "closed", merged: true, mergedAt: "2027-01-12T09:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 50, 4)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "done", pr_number: 4, merged_at: "2027-01-12T09:00:00Z" })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
    // a later webhook for the same merge changes nothing
    await ev(w, "pull_request", "closed", pullPayload(4, "slot-101-fix", HEAD, "Work", { merged: true }))
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
  })

  it("two merged PRs are closed oldest first, so the second ticket is unlocked in time", async () => {
    const w = await inProgress()
    w.pulls.set(5, pull(5, { headRef: "slot-102-free", headSha: "h5", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    w.pulls.set(4, pull(4, { headRef: "slot-101-fix", headSha: "h4", state: "closed", merged: true, mergedAt: "2027-01-12T09:00:00Z" }))
    greenRun(w, "SLOT-101", "h4", 51, 4)
    greenRun(w, "SLOT-102", "h5", 52, 5)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("done")
    // the second PR was met while its ticket was still locked: it is picked up by the next reconcile
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "done", pr_number: 5 })
    expect(w.byCode("SLOT-103").status).toBe("open")
  })

  it("a PR closed without merge is not linked by the search", async () => {
    const w = await inProgress()
    w.pulls.set(4, pull(4, { headRef: "slot-101-fix", state: "closed", merged: false }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
  })

  it("an old merged PR that names a done ticket is not linked to the ticket in work", async () => {
    const w = await inProgress()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(9, pull(9, { headRef: "cleanup", title: "SLOT-101 follow-up", state: "closed", merged: true, mergedAt: "2027-01-10T09:00:00Z" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "open", pr_number: null })
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
    expect(w.activity.filter((x) => x.kind === "merged")).toHaveLength(0)
  })

  it("a blocked run found by the reconcile is handled once: no attempt, no second feed line", async () => {
    const w = await inProgress()
    w.files.set(1, ["tests/a.test.ts"])
    w.pulls.set(1, pull(1, { headRef: "slot-101-fix" }))
    w.runs.set(HEAD, [{ id: 80, attempt: 1, event: "pull_request", headSha: HEAD, headRepoId: 900, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "failure", status: "completed", url: null, completedAt: "2027-01-11T15:00:00Z" }])
    await reconcile(w.deps, "u1")
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 0, last_run_id: 80 })
    expect(w.activity.filter((a) => a.kind === "tests_blocked")).toHaveLength(1)
  })

  it("a PR closed without merge is unlinked", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.pulls.set(1, pull(1, { state: "closed" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: null, status: "in_progress" })
  })

  it("a PR whose opened event was lost is linked by the three rules, and its finished run is counted", async () => {
    const w = await inProgress()
    w.pulls.set(1, pull(1, { headRef: "slot-101-fix" }))
    w.runs.set(HEAD, [{ id: 50, attempt: 1, event: "pull_request", headSha: HEAD, headRepoId: 900, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "success", status: "completed", url: `https://github.com/${REPO}/actions/runs/50`, completedAt: "2027-01-11T15:00:00Z" }])
    const ok = { ...fixture("passed.json"), ticket: "SLOT-101" }
    w.artifacts.set(50, reportZip(withRun(ok, 50, 1, 1)))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ pr_number: 1, head_sha: HEAD, status: "in_review", attempts: 1 })
    expect(w.activity.map((a) => a.kind)).toEqual(expect.arrayContaining(["pr_opened", "tests_result"]))
  })

  it("a finished run whose event was lost is counted once, also over repeated reconciles", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.pulls.set(1, pull(1))
    w.runs.set(HEAD, [
      { id: 61, attempt: 1, event: "pull_request", headSha: HEAD, headRepoId: 900, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "cancelled", status: "completed", url: null, completedAt: null },
      { id: 60, attempt: 1, event: "pull_request", headSha: HEAD, headRepoId: 900, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "failure", status: "completed", url: null, completedAt: "2027-01-11T15:00:00Z" },
    ])
    w.artifacts.set(60, reportZip(withRun({ ...fixture("failed.json"), ticket: "SLOT-101" }, 60, 1, 1)))
    await reconcile(w.deps, "u1")
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 1, last_run_id: 60 })
    expect(w.byCode("SLOT-101").tests_result?.status).toBe("failed")
  })

  it("a run without an event field is not counted (only pull_request runs are)", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.pulls.set(1, pull(1))
    w.runs.set(HEAD, [{ id: 60, attempt: 1, headSha: HEAD, headRepoId: 900, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "failure", status: "completed", url: null, completedAt: "2027-01-11T15:00:00Z" }])
    w.artifacts.set(60, reportZip(withRun({ ...fixture("failed.json"), ticket: "SLOT-101" }, 60, 1, 1)))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 0, last_run_id: null })
  })

  it("a new head found at GitHub moves an in_review ticket back to in_progress", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "in_review"
    w.pulls.set(1, pull(1, { headSha: "newsha" }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ head_sha: "newsha", status: "in_progress" })
  })
})

describe("reconcile: fork PRs", () => {
  it("a fork PR is never linked, and does not stop the user's only own PR from being linked", async () => {
    const w = await inProgress()
    w.pulls.set(8, pull(8, { headRef: "slot-101-evil", headRepoId: 555 }))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pr_number).toBeNull()
    w.pulls.set(9, pull(9, { headRef: "my-fix" }))
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").pr_number).toBe(9)
  })

  it("the rule 'the only open PR' ignores fork PRs", async () => {
    const w = await inProgress()
    w.pulls.set(8, pull(8, { headRef: "x", headRepoId: 555 }))
    w.pulls.set(9, pull(9, { headRef: "my-fix" }))
    await ev(w, "pull_request", "opened", pullPayload(9, "my-fix", HEAD, "Fix"))
    expect(w.byCode("SLOT-101").pr_number).toBe(9)
  })

  it("a run of a fork head is not counted by the reconcile", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.pulls.set(1, pull(1))
    w.runs.set(HEAD, [{ id: 70, attempt: 1, event: "pull_request", headSha: HEAD, headRepoId: 555, headBranch: "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "success", status: "completed", url: null, completedAt: null }])
    w.artifacts.set(70, reportZip(withRun({ ...fixture("failed.json"), ticket: "SLOT-101" }, 70, 1, 1)))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").attempts).toBe(0)
  })
})

describe("reconcile: GitHub errors", () => {
  it("do not throw; the stored state stays", async () => {
    const w = await inProgress()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    w.fail.pulls = true
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(reconcile(w.deps, "u1")).resolves.toEqual({ ran: true })
    expect(w.byCode("SLOT-101")).toMatchObject({ status: "in_progress", pr_number: 1 })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it("a store error does not throw either", async () => {
    const w = await inProgress()
    vi.spyOn(w.store, "findActiveSprintRunForUser").mockRejectedValueOnce(new Error("db down"))
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(reconcile(w.deps, "u1")).resolves.toMatchObject({ ran: false })
    spy.mockRestore()
  })
})

describe("reconcile: a run counts only when the report names the PR", () => {
  async function linked() {
    const w = await inProgress()
    w.pulls.set(1, pull(1, { headRef: "slot-101-fix" }))
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-fix", HEAD))
    return w
  }
  const ok = () => ({ ...fixture("passed.json"), ticket: "SLOT-101" })
  const two = (w: Awaited<ReturnType<typeof linked>>) => {
    greenRun(w, "SLOT-101", HEAD, 50, 1)
    const right = w.runs.get(HEAD)![0]
    // run 60 (newer) of another PR with the same commit; run 50 of PR 1
    w.runs.set(HEAD, [{ ...right, id: 60 }, right])
    w.artifacts.set(60, reportZip(withRun(ok(), 60, 1, 9)))
    w.artifacts.set(50, reportZip(withRun(ok(), 50, 1, 1)))
  }

  it("the newer run of another PR is skipped (logged, not marked) and the right run of the same commit is counted", async () => {
    const w = await linked()
    two(w)
    const spy = vi.spyOn(console, "info").mockImplementation(() => {})
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 1, last_run_id: 50 })
    expect(spy.mock.calls.map((c) => c[0])).toContain("[tickets] grade_run_pr_mismatch run 60/1")
    spy.mockRestore()
  })

  it("only a run of another PR: nothing counted", async () => {
    const w = await linked()
    greenRun(w, "SLOT-101", HEAD, 60, 1)
    w.artifacts.set(60, reportZip(withRun(ok(), 60, 1, 9)))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 0, last_run_id: null })
  })

  it("base_ref other than main in the report is not counted", async () => {
    const w = await linked()
    greenRun(w, "SLOT-101", HEAD, 60, 1)
    w.artifacts.set(60, reportZip(withRun(ok(), 60, 1, 1, { base_ref: "dev" })))
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").attempts).toBe(0)
  })
  it("a newer run without a report is skipped and the older valid run is counted (it does not take last_run_id)", async () => {
    const w = await linked()
    two(w)
    w.runs.set(HEAD, [{ ...w.runs.get(HEAD)![1], id: 70 }, w.runs.get(HEAD)![1]])
    w.artifacts.set(70, null)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ attempts: 1, last_run_id: 50 })
  })

  it("no valid report at all: no_report is recorded for the only ticket with this head", async () => {
    const w = await linked()
    greenRun(w, "SLOT-101", HEAD, 70, 1)
    w.artifacts.set(70, null)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").tests_result).toMatchObject({ status: "error", error_kind: "no_report" })
  })

  it("no_report is not recorded when two tickets in work have this head", async () => {
    const w = await linked()
    greenRun(w, "SLOT-101", HEAD, 70, 1)
    w.artifacts.set(70, null)
    const other = w.ticketRuns.get(w.byCode("SLOT-102").id)!
    other.status = "open"
    other.pr_number = 2
    other.head_sha = HEAD
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ tests_result: null, attempts: 0 })
  })

  it("a run without a report does not roll back a valid result of the same PR and head", async () => {
    const w = await linked()
    passReport(w, "SLOT-101", HEAD, 50, 1)
    greenRun(w, "SLOT-101", HEAD, 90, 1)
    w.artifacts.set(90, null)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101")).toMatchObject({ last_run_id: 50 })
    expect(w.byCode("SLOT-101").tests_result).toMatchObject({ status: "passed" })
  })

})
