import { describe, expect, it, vi } from "vitest"
import { linkPullRequest } from "@/lib/tickets/link"
import { loadLoop } from "@/lib/tickets/loop"
import { reconcile } from "@/lib/tickets/reconcile"
import { MAX_REREADS } from "@/lib/tickets/observed"
import type { TestsResult } from "@/lib/tickets/types"
import { evMirrored, ev, HEAD, fixture, greenRun, openPull, pullPayload, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>

const SHA1 = "1111111111111111111111111111111111111111"
const SHA2 = "2222222222222222222222222222222222222222"
const SHA3 = "3333333333333333333333333333333333333333"
const BRANCH = "slot-101-services-page"
const at = (second: number) => new Date(Date.parse("2027-01-12T10:00:00Z") + second * 1000).toISOString()
const snap = (over: Parameters<typeof openPull>[1] = {}) => openPull(1, { headRef: BRANCH, ...over })
const t101 = (w: World) => w.byCode("SLOT-101")
const linkArgs = (headSha: string, observedAt: string, expectedRevision?: number) => ({ pr: 1, headSha, base: "main", prBranch: BRANCH, observedAt, expectedRevision })

async function started() {
  const w = world()
  await w.start()
  return w
}

describe("revision: a re-read of the same second writes only if nothing was written since the conflict", () => {
  it("store: the conflict reports the revision; the repeat with that revision writes, with an older one it conflicts again", async () => {
    const w = await started()
    const id = t101(w).id
    expect((await w.store.linkPr(id, linkArgs(SHA1, at(1)))).linked).toBe(true)
    const conflict = await w.store.linkPr(id, linkArgs(SHA2, at(1)))
    expect(conflict).toMatchObject({ linked: false, reason: "same_time_conflict", revision: w.revisionOf(id) })
    const revision = conflict.revision as number
    // a conflict never writes, so it does not move the revision
    expect(w.revisionOf(id)).toBe(revision)
    const stale = await w.store.linkPr(id, linkArgs(SHA2, at(1), revision - 1))
    expect(stale).toMatchObject({ linked: false, reason: "same_time_conflict", revision })
    expect((await w.store.linkPr(id, linkArgs(SHA2, at(1), revision))).linked).toBe(true)
    expect(t101(w).head_sha).toBe(SHA2)
    expect(w.revisionOf(id)).toBeGreaterThan(revision)
  })

  it("store: an older time is stale whatever the revision is", async () => {
    const w = await started()
    const id = t101(w).id
    await w.store.linkPr(id, linkArgs(SHA1, at(5)))
    expect(await w.store.linkPr(id, linkArgs(SHA2, at(3), w.revisionOf(id)))).toMatchObject({ linked: false, reason: "stale", revision: null })
    expect(t101(w).head_sha).toBe(SHA1)
  })

  it("store: unlink is ordered the same way", async () => {
    const w = await started()
    const id = t101(w).id
    await w.store.linkPr(id, linkArgs(SHA1, at(1)))
    const conflict = await w.store.unlinkPr(id, 1, at(1))
    expect(conflict).toMatchObject({ unlinked: false, reason: "same_time_conflict", revision: w.revisionOf(id) })
    expect(await w.store.unlinkPr(id, 1, at(1), (conflict.revision as number) - 1)).toMatchObject({ unlinked: false, reason: "same_time_conflict" })
    expect(t101(w).pr_number).toBe(1)
    expect(await w.store.unlinkPr(id, 1, at(1), conflict.revision as number)).toMatchObject({ unlinked: true })
    expect(t101(w).pr_number).toBeNull()
  })

  it("race: A conflicts at r, B records a fresher snapshot of the same second (r+1), A's repeat is refused and A reads again: the result is B's snapshot", async () => {
    const w = await started()
    vi.mocked(w.gh.getPull).mockResolvedValueOnce(snap({ headSha: SHA1, updatedAt: at(1) }))
    await evMirrored(w, "pull_request", "opened", pullPayload(1, BRANCH, SHA1))
    const id = t101(w).id
    const outcomes: { head: string; reason: string | null; linked: boolean }[] = []
    const original = w.store.linkPr
    vi.spyOn(w.store, "linkPr").mockImplementation(async (rid, input) => {
      const out = await original(rid, input)
      outcomes.push({ head: input.headSha, reason: out.reason, linked: out.linked })
      return out
    })
    // A: its first read has sha2 in the recorded second -> conflict at revision r
    vi.mocked(w.gh.getPull).mockResolvedValueOnce(snap({ headSha: SHA2, updatedAt: at(1) }))
    // A's re-read: before it returns, handler B (which had its own conflict) records sha3 of the same second; A's read predates that write.
    vi.mocked(w.gh.getPull).mockImplementationOnce(async () => {
      await original(id, linkArgs(SHA3, at(1), w.revisionOf(id)))
      return snap({ headSha: SHA2, updatedAt: at(1) })
    })
    // A's second re-read sees what GitHub really holds now.
    vi.mocked(w.gh.getPull).mockResolvedValueOnce(snap({ headSha: SHA3, updatedAt: at(1) }))
    await ev(w, "pull_request", "synchronize", pullPayload(1, BRANCH, SHA2))
    expect(t101(w).head_sha).toBe(SHA3)
    const a = outcomes.filter((o) => o.head === SHA2)
    expect(a.every((o) => !o.linked)).toBe(true)
    expect(a.map((o) => o.reason)).toEqual(["same_time_conflict", "same_time_conflict"])
  })

  it("a revision belongs to its row: a re-read that lands in another ticket row with the same revision does not write there", async () => {
    const w = await started()
    const x = w.byCode("SLOT-101")
    const y = w.byCode("SLOT-102")
    w.ticketRuns.get(y.id)!.status = "open"
    // Y holds PR 1 recorded in second 1; X is another row
    await w.store.linkPr(y.id, { ...linkArgs(SHA1, at(1)), prBranch: "feature" })
    const revision = w.revisionOf(y.id)
    const loop = (await loadLoop(w.deps, w.sprintRuns.get("sr1")!))!
    const pr = { ...snap({ headSha: SHA2, updatedAt: at(1), headRef: "feature", title: "SLOT-102 work" }), expectedRevision: { ticketRunId: x.id, revision } }
    // the same number, but it was reported for X: not sent for Y, so Y conflicts
    await expect(linkPullRequest(w.deps, loop, pr, false)).rejects.toMatchObject({ name: "SameTimeConflictError", expected: { ticketRunId: y.id, revision } })
    expect(w.byCode("SLOT-102").head_sha).toBe(SHA1)
    // reported for Y itself: written
    await linkPullRequest(w.deps, loop, { ...pr, expectedRevision: { ticketRunId: y.id, revision } }, false)
    expect(w.byCode("SLOT-102").head_sha).toBe(SHA2)
  })

  it("race: the conflict that never goes away ends in an error after MAX_REREADS re-reads", async () => {
    const w = await started()
    vi.mocked(w.gh.getPull).mockResolvedValueOnce(snap({ headSha: SHA1, updatedAt: at(1) }))
    await evMirrored(w, "pull_request", "opened", pullPayload(1, BRANCH, SHA1))
    const id = t101(w).id
    const original = w.store.linkPr
    let reads = 0
    // every read is overtaken by another write of the same second
    vi.mocked(w.gh.getPull).mockImplementation(async () => {
      reads++
      if (reads > 1) await original(id, linkArgs(reads % 2 ? SHA1 : SHA3, at(1), w.revisionOf(id)))
      return snap({ headSha: SHA2, updatedAt: at(1) })
    })
    await expect(ev(w, "pull_request", "synchronize", pullPayload(1, BRANCH, SHA2))).rejects.toThrow("same_time_conflict")
    expect(reads).toBe(1 + MAX_REREADS)
    expect(t101(w).head_sha).not.toBe(SHA2)
  })
})

describe("no_report is kept apart from the order of confirmed runs", () => {
  const BLANK = 90
  const VALID = 50
  const result = (over: Partial<TestsResult>): TestsResult => ({
    version: 1, status: "failed", error_kind: null, block_reason: null, passed: 1, total: 2, head_sha: HEAD, pr_number: 5, ticket: "SLOT-102",
    run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T09:00:00Z" }, criteria: [], ...over,
  })
  const noReport = (): TestsResult => result({ status: "error", error_kind: "no_report", passed: 0, total: 0 })

  async function second() {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await evMirrored(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
    return w
  }
  const t102 = (w: World) => w.byCode("SLOT-102")
  const runEvent = (w: World, id: number) => ev(w, "workflow_run", "completed", workflowPayload(id))
  const validReport = (id: number) => reportZip(withRun(fixture("failed.json"), id))

  it("store: a no_report takes its own position, never last_run_*; a repeat adds nothing", async () => {
    const w = await second()
    const id = t102(w).id
    const input = { pr: 5, headSha: HEAD, runId: BLANK, attempt: 1, result: noReport(), nextStatus: "in_progress" as const }
    expect(await w.store.applyTestRun(id, input)).toBe("applied")
    expect(t102(w)).toMatchObject({ attempts: 1, last_run_id: null, last_run_attempt: null, no_report_run_id: BLANK, no_report_run_attempt: 1 })
    expect(await w.store.applyTestRun(id, input)).toBe("duplicate")
    expect(await w.store.applyTestRun(id, { ...input, runId: BLANK - 1 })).toBe("duplicate")
    expect(t102(w).attempts).toBe(1)
    // a newer attempt of the same run is a new no_report run: one more attempt (unchanged semantics)
    expect(await w.store.applyTestRun(id, { ...input, attempt: 2 })).toBe("applied")
    expect(t102(w)).toMatchObject({ attempts: 2, no_report_run_attempt: 2 })
  })

  it("store: a valid run with a smaller id after a no_report is counted and replaces it", async () => {
    const w = await second()
    const id = t102(w).id
    await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: BLANK, attempt: 1, result: noReport(), nextStatus: "in_progress" })
    expect(await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: VALID, attempt: 1, result: result({}), nextStatus: "in_progress" })).toBe("applied")
    expect(t102(w)).toMatchObject({ attempts: 2, last_run_id: VALID, no_report_run_id: BLANK })
    expect(t102(w).tests_result).toMatchObject({ status: "failed" })
  })

  it("store: a no_report never replaces a result of the same PR and head (also a blocked one), whatever the order", async () => {
    const w = await second()
    const id = t102(w).id
    await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: VALID, attempt: 1, result: result({}), nextStatus: "in_progress" })
    expect(await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: BLANK, attempt: 1, result: noReport(), nextStatus: "in_progress" })).toBe("duplicate")
    expect(t102(w)).toMatchObject({ attempts: 1, last_run_id: VALID, no_report_run_id: null })
    expect(t102(w).tests_result).toMatchObject({ status: "failed" })

    const blocked = result({ status: "error", block_reason: "tests_or_ci_modified", passed: 0, total: 0 })
    await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: 60, attempt: 1, result: blocked, nextStatus: "in_progress", countAttempt: false })
    expect(await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: BLANK, attempt: 1, result: noReport(), nextStatus: "in_progress" })).toBe("duplicate")
    expect(t102(w).tests_result).toMatchObject({ block_reason: "tests_or_ci_modified" })
  })

  it("store: a no_report for a new head replaces a result of the old head", async () => {
    const w = await second()
    const id = t102(w).id
    // the result of an older head (the store stamps head_sha itself, so it is put in directly)
    w.ticketRuns.get(id)!.tests_result = result({ head_sha: "old" })
    expect(await w.store.applyTestRun(id, { pr: 5, headSha: HEAD, runId: BLANK, attempt: 1, result: noReport(), nextStatus: "in_progress" })).toBe("applied")
    expect(t102(w).tests_result).toMatchObject({ error_kind: "no_report" })
  })

  it("webhook: the newer run without a report arrives first, the older valid run is still counted", async () => {
    const w = await second()
    w.artifacts.set(BLANK, null)
    w.artifacts.set(VALID, validReport(VALID))
    await runEvent(w, BLANK)
    expect(t102(w).tests_result).toMatchObject({ error_kind: "no_report" })
    await runEvent(w, VALID)
    expect(t102(w)).toMatchObject({ attempts: 2, last_run_id: VALID, no_report_run_id: BLANK })
    expect(t102(w).tests_result).toMatchObject({ status: "failed", total: 4 })
    // the delivery of the same runs again changes nothing
    await runEvent(w, BLANK)
    await runEvent(w, VALID)
    expect(t102(w)).toMatchObject({ attempts: 2, last_run_id: VALID, no_report_run_id: BLANK })
    expect(t102(w).tests_result).toMatchObject({ status: "failed" })
  })

  it("webhook: a repeated no_report run is idempotent", async () => {
    const w = await second()
    w.artifacts.set(BLANK, null)
    await runEvent(w, BLANK)
    await runEvent(w, BLANK)
    expect(t102(w)).toMatchObject({ attempts: 1, no_report_run_id: BLANK, last_run_id: null })
    expect(w.activity.filter((a) => a.kind === "tests_no_report")).toHaveLength(1)
  })

  it("reconcile: no_report first (webhook), then the sweep finds the older valid run and counts it; the blank run is not counted again", async () => {
    const w = await second()
    greenRun(w, "SLOT-102", HEAD, VALID, 5)
    const valid = w.runs.get(HEAD)![0]
    w.runs.set(HEAD, [{ ...valid, id: BLANK }, valid])
    w.artifacts.set(BLANK, null)
    await runEvent(w, BLANK)
    expect(t102(w).tests_result).toMatchObject({ error_kind: "no_report" })
    await reconcile(w.deps, "u1")
    expect(t102(w)).toMatchObject({ attempts: 2, last_run_id: VALID, no_report_run_id: BLANK })
    expect(t102(w).tests_result).toMatchObject({ status: "passed" })
  })

  it("reconcile: the blank run that is counted already is not a candidate again", async () => {
    const w = await second()
    greenRun(w, "SLOT-102", HEAD, BLANK, 5)
    w.artifacts.set(BLANK, null)
    await reconcile(w.deps, "u1")
    expect(t102(w)).toMatchObject({ attempts: 1, no_report_run_id: BLANK })
    const downloads = vi.mocked(w.gh.downloadGradeArtifact).mock.calls.length
    w.clock.now += 120_000
    await reconcile(w.deps, "u1")
    expect(t102(w).attempts).toBe(1)
    expect(vi.mocked(w.gh.downloadGradeArtifact).mock.calls.length - downloads).toBeLessThanOrEqual(1)
  })

  it.each([
    ["valid first", [VALID, BLANK]],
    ["no_report first", [BLANK, VALID]],
  ])("in parallel (%s): the valid result stays", async (_name, order) => {
    const w = await second()
    w.artifacts.set(BLANK, null)
    w.artifacts.set(VALID, validReport(VALID))
    await Promise.all(order.map((id) => runEvent(w, id)))
    expect(t102(w).tests_result).toMatchObject({ status: "failed", total: 4 })
    expect(t102(w)).toMatchObject({ last_run_id: VALID })
  })
})
