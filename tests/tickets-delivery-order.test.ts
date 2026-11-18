import { describe, expect, it, vi } from "vitest"
import { ev, HEAD, fixture, greenRun, openPull, pullPayload, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
type PullOver = Parameters<typeof openPull>[1]

const SHA1 = "1111111111111111111111111111111111111111"
const SHA2 = "2222222222222222222222222222222222222222"
const BRANCH = "slot-101-services-page"
const MERGED_AT = "2027-01-12T10:00:00Z"

/** The state GitHub reports NOW for PR `n` (a test changes it between deliveries; the payload of a delivery may be older). */
const github = (w: World, n: number, over: PullOver = {}) => w.pulls.set(n, openPull(n, { headRef: BRANCH, ...over }))
const closedMerged = (over: PullOver = {}): PullOver => ({ state: "closed", merged: true, mergedAt: MERGED_AT, ...over })
const signal = (w: World, action: string, n: number, sha: string, extra: Record<string, unknown> = {}) =>
  ev(w, "pull_request", action, pullPayload(n, BRANCH, sha, "Work", extra))
const t101 = (w: World) => w.byCode("SLOT-101")
const snapshot = (w: World) => JSON.stringify([[...w.ticketRuns.values()], w.activity, [...w.sprintRuns.values()]])

async function started() {
  const w = world()
  await w.start()
  return w
}

describe("pull_request is only a signal: the state is read from GitHub", () => {
  it("an old synchronize (sha1) after a new one (sha2) does not roll the head back", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    github(w, 1, { headSha: SHA2 })
    await signal(w, "synchronize", 1, SHA2)
    expect(t101(w).head_sha).toBe(SHA2)
    await signal(w, "synchronize", 1, SHA1) // delivered late, GitHub still has sha2
    expect(t101(w)).toMatchObject({ pr_number: 1, head_sha: SHA2 })
  })

  it("a late closed after a reopened leaves the PR linked", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    github(w, 1, { headSha: SHA1 }) // closed, then reopened: open at GitHub now
    await signal(w, "reopened", 1, SHA1)
    await signal(w, "closed", 1, SHA1) // the old delivery
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: 1, head_sha: SHA1 })
  })

  it("a late closed (merged) of a PR that is open again does not close the ticket", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    await signal(w, "closed", 1, SHA1, { merged: true, merged_at: MERGED_AT })
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: 1 })
    expect(w.activity.filter((a) => a.kind === "merged" || a.kind === "merged_unpassed")).toHaveLength(0)
  })

  it("closed is judged by the fresh state, not by the payload: merged at GitHub with an old head in the payload uses the real head", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    github(w, 1, closedMerged({ headSha: SHA2 }))
    await signal(w, "closed", 1, SHA1)
    expect(w.activity.find((a) => a.kind === "merged_unpassed")?.params).toMatchObject({ pr: 1, head_sha: SHA2 })
    expect(t101(w).merged_head_sha).toBe(SHA2)
  })

  it("closed without merge at GitHub unlinks even if the payload claims a merge", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    github(w, 1, { headSha: SHA1, state: "closed" })
    await signal(w, "closed", 1, SHA1, { merged: true, merged_at: MERGED_AT })
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: null })
    expect(w.activity.filter((a) => a.kind === "merged_unpassed")).toHaveLength(0)
  })

  it("GitHub cannot be read: the error goes up and nothing is written", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1 })
    await signal(w, "opened", 1, SHA1)
    const before = snapshot(w)
    w.fail.pulls = true
    for (const action of ["synchronize", "closed", "opened"]) {
      await expect(signal(w, action, 1, SHA2, { merged: true, merged_at: MERGED_AT })).rejects.toThrow()
    }
    w.fail.pulls = false
    expect(snapshot(w)).toBe(before)
  })

  it.each([0, -3, 1.5, "7", null])("a PR number %s in the payload is ignored without reading GitHub", async (number) => {
    const w = await started()
    await ev(w, "pull_request", "opened", { repository: { id: 900, full_name: "org/slotly-octo" }, pull_request: { number } })
    expect(w.gh.getPull).not.toHaveBeenCalled()
  })

  it("a PR that GitHub does not find (404) is ignored: nothing is written, an unlinked PR does not get linked", async () => {
    const w = await started()
    const before = snapshot(w)
    await signal(w, "opened", 9, SHA1) // no PR 9 in the stub GitHub
    expect(w.gh.getPull).toHaveBeenCalledWith(expect.anything(), 9)
    expect(await vi.mocked(w.gh.getPull).mock.results[0].value).toBeNull()
    expect(snapshot(w)).toBe(before)
    expect(t101(w).pr_number).toBeNull()
  })

  it("a PR whose base repository is not its head repository (fork) is not linked", async () => {
    const w = await started()
    github(w, 1, { headSha: SHA1, baseRepoId: 12345 })
    await signal(w, "opened", 1, SHA1)
    expect(t101(w)).toMatchObject({ status: "open", pr_number: null })
    github(w, 1, { headSha: SHA1, baseRepoId: null })
    await signal(w, "opened", 1, SHA1)
    expect(t101(w).pr_number).toBeNull()
  })
})

describe("base other than main", () => {
  it("a PR into another branch is not linked, its merge does not close the ticket, its run is not counted", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD, baseRef: "develop" })
    await signal(w, "opened", 1, HEAD)
    expect(t101(w)).toMatchObject({ status: "open", pr_number: null })
    github(w, 1, closedMerged({ headSha: HEAD, baseRef: "develop" }))
    await signal(w, "closed", 1, HEAD, { merged: true })
    expect(t101(w)).toMatchObject({ status: "open", pr_number: null, merged_pr_number: null, merged_head_sha: null })
    greenRun(w, "SLOT-101", HEAD, 900)
    await ev(w, "workflow_run", "completed", workflowPayload(900, { conclusion: "success", head_sha: HEAD, head_branch: BRANCH, pull_requests: [{ number: 1 }] }))
    expect(t101(w)).toMatchObject({ attempts: 0, tests_result: null })
    expect(w.activity.filter((a) => ["merged", "merged_unpassed", "tests_result"].includes(a.kind))).toHaveLength(0)
  })

  it("a linked PR whose base was changed to another branch (edited) is unlinked", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD })
    await signal(w, "opened", 1, HEAD)
    expect(t101(w).pr_number).toBe(1)
    github(w, 1, { headSha: HEAD, baseRef: "develop" })
    await signal(w, "edited", 1, HEAD)
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: null, head_sha: null })
  })

  it("a linked PR merged after its base was changed (the edited event was lost) does not close the ticket", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD })
    await signal(w, "opened", 1, HEAD)
    github(w, 1, closedMerged({ headSha: HEAD, baseRef: "develop" }))
    await signal(w, "closed", 1, HEAD, { merged: true })
    expect(t101(w)).toMatchObject({ status: "in_progress", pr_number: null, merged_pr_number: null })
    expect(w.activity.filter((a) => a.kind === "merged" || a.kind === "merged_unpassed")).toHaveLength(0)
  })

  it("a grade run of a linked PR whose base is not main now is not counted", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD })
    await signal(w, "opened", 1, HEAD)
    github(w, 1, { headSha: HEAD, baseRef: "develop" })
    greenRun(w, "SLOT-101", HEAD, 901)
    await ev(w, "workflow_run", "completed", workflowPayload(901, { conclusion: "success", head_sha: HEAD, head_branch: BRANCH, pull_requests: [{ number: 1 }] }))
    expect(t101(w)).toMatchObject({ attempts: 0, tests_result: null })
  })

  it("a late pass for a PR merged into another branch does not close the ticket", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD })
    await signal(w, "opened", 1, HEAD)
    // The ticket remembers the merge (as if it had been recorded while the PR still went into main) ...
    const run = w.ticketRuns.get(t101(w).id)!
    run.pr_number = null
    run.head_sha = null
    run.merged_pr_number = 1
    run.merged_head_sha = HEAD
    // ... but GitHub says the PR was merged into develop.
    github(w, 1, closedMerged({ headSha: HEAD, baseRef: "develop" }))
    greenRun(w, "SLOT-101", HEAD, 902)
    await ev(w, "workflow_run", "completed", workflowPayload(902, { conclusion: "success", head_sha: HEAD, head_branch: BRANCH, pull_requests: [{ number: 1 }] }))
    expect(t101(w).status).toBe("in_progress")
  })
})

describe("workflow_run and merge in any order", () => {
  it("a run before opened is not counted; after opened, a repeated run counts", async () => {
    const w = await started()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    github(w, 5, { headRef: "slot-102-free-slots", headSha: HEAD })
    w.artifacts.set(77, reportZip(withRun(fixture("failed.json"), 77)))
    const delivery = () => ev(w, "workflow_run", "completed", workflowPayload(77))
    await delivery()
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, tests_result: null, pr_number: null })
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
    expect(w.byCode("SLOT-102").pr_number).toBe(5)
    await delivery()
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 1, last_run_id: 77 })
    expect(w.byCode("SLOT-102").tests_result).toMatchObject({ pr_number: 5, head_sha: HEAD })
  })

  it("closed (merged) before the run, then a late pass: the ticket is done, once", async () => {
    const w = await started()
    github(w, 1, { headSha: HEAD })
    await signal(w, "opened", 1, HEAD)
    github(w, 1, closedMerged({ headSha: HEAD }))
    await signal(w, "closed", 1, HEAD, { merged: true, merged_at: MERGED_AT })
    expect(t101(w)).toMatchObject({ status: "in_progress", merged_pr_number: 1, merged_head_sha: HEAD })
    greenRun(w, "SLOT-101", HEAD, 903)
    const late = () => ev(w, "workflow_run", "completed", workflowPayload(903, { conclusion: "success", head_sha: HEAD, head_branch: BRANCH, pull_requests: [{ number: 1 }] }))
    await late()
    await late()
    expect(t101(w)).toMatchObject({ status: "done", attempts: 1 })
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
    expect(w.activity.filter((a) => a.kind === "tests_result")).toHaveLength(1)
  })
})

describe("every delivery twice: no duplicate state or feed", () => {
  it("opened, synchronize, a run, closed (merged)", async () => {
    const w = await started()
    const twice = async (fn: () => Promise<unknown>) => {
      await fn()
      const once = snapshot(w)
      await fn()
      expect(snapshot(w)).toBe(once)
    }
    github(w, 1, { headSha: SHA1 })
    await twice(() => signal(w, "opened", 1, SHA1))
    github(w, 1, { headSha: HEAD })
    await twice(() => signal(w, "synchronize", 1, HEAD))
    greenRun(w, "SLOT-101", HEAD, 904)
    await twice(() => ev(w, "workflow_run", "completed", workflowPayload(904, { conclusion: "success", head_sha: HEAD, head_branch: BRANCH, pull_requests: [{ number: 1 }] })))
    expect(t101(w).status).toBe("in_review")
    github(w, 1, closedMerged({ headSha: HEAD }))
    await twice(() => signal(w, "closed", 1, HEAD, { merged: true, merged_at: MERGED_AT }))
    expect(t101(w).status).toBe("done")
    expect(w.activity.filter((a) => a.kind === "pr_opened")).toHaveLength(1)
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(1)
    expect(w.activity.filter((a) => a.kind === "tests_result")).toHaveLength(1)
  })
})
