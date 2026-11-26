import { strToU8, zipSync } from "fflate"
import { describe, expect, it, vi } from "vitest"
import { evMirrored as ev, HEAD, fixture, openPull, pullPayload, reportFor, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"
import { GRADE_RUN_NO_TICKET, GRADE_RUN_PR_MISMATCH } from "@/lib/tickets/grade"

type World = ReturnType<typeof world>

/** SLOT-101 is done, SLOT-102 is open with PR #5 at HEAD (the usual state before a grade run). */
async function secondTicket(opts: Parameters<typeof world>[0] = {}) {
  const w = world(opts)
  await w.start()
  w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
  w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
  w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
  await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
  return w
}
const run = (w: World, id: number, over: Record<string, unknown> = {}) => ev(w, "workflow_run", "completed", workflowPayload(id, over))
const result = (w: World) => w.byCode("SLOT-102").tests_result!

describe("grade run: results", () => {
  it("red report: failed, 3 of 4 passed, ticket stays in progress", async () => {
    const w = await secondTicket()
    w.artifacts.set(44156966659, reportZip(withRun(fixture("failed.json"), 44156966659)))
    await run(w, 44156966659)
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "in_progress", attempts: 1, last_run_id: 44156966659, last_run_attempt: 1 })
    expect(result(w)).toMatchObject({
      version: 1, status: "failed", error_kind: null, block_reason: null, passed: 3, total: 4, head_sha: HEAD, ticket: "SLOT-102",
      run: { id: 44156966659, attempt: 1, url: expect.stringContaining("/actions/runs/44156966659"), completed_at: "2027-01-11T14:33:00Z" },
    })
    expect(result(w).criteria.find((c) => c.id === "SLOT-102/API/AC2")).toMatchObject({ status: "failed", expected: "200 []", got: "500" })
    expect(w.activity.find((a) => a.kind === "tests_result")?.params).toEqual({ ticket: "SLOT-102", passed: 3, total: 4, status: "failed" })
  })

  it("skipped criteria are not counted", async () => {
    const w = await secondTicket()
    const criteria = (fixture("failed.json").criteria as Record<string, unknown>[]).map((c, i) => (i === 0 ? { ...c, status: "skipped" } : c))
    w.artifacts.set(1, reportZip(withRun(reportFor("failed.json", { criteria }), 1)))
    await run(w, 1)
    expect(result(w)).toMatchObject({ passed: 2, total: 3 })
  })

  it("passed/total count only the criteria of the ticket's own suite (RL-26); criteria keep all suites", async () => {
    const w = await secondTicket()
    const own = fixture("failed.json").criteria as Record<string, unknown>[]
    const other = (suite: string, n: number) => ({ id: `${suite}/API/AC${n}`, suite, kind: "api", title: `AC${n}: other`, status: "passed", expected: null, got: null })
    const criteria = [other("scaffold", 1), other("scaffold", 2), other("SLOT-101", 1), ...own]
    w.artifacts.set(1, reportZip(withRun(reportFor("failed.json", { criteria }), 1)))
    await run(w, 1)
    expect(result(w)).toMatchObject({ status: "failed", passed: 3, total: 4 })
    expect(result(w).criteria).toHaveLength(7)
    expect(w.activity.find((a) => a.kind === "tests_result")?.params).toEqual({ ticket: "SLOT-102", passed: 3, total: 4, status: "failed" })
  })

  it("green report: passed and the ticket goes to review", async () => {
    const w = await secondTicket()
    const criteria = (fixture("failed.json").criteria as Record<string, unknown>[]).map((c) => ({ ...c, status: "passed", expected: null, got: null }))
    w.artifacts.set(1, reportZip(withRun(reportFor("failed.json", { criteria }), 1)))
    await run(w, 1)
    expect(w.byCode("SLOT-102").status).toBe("in_review")
    expect(result(w)).toMatchObject({ status: "passed", passed: 4, total: 4 })
  })

  it("does not trust the status field of the report", async () => {
    const w = await secondTicket()
    w.artifacts.set(1, reportZip(withRun({ ...fixture("failed.json"), status: "passed" }, 1)))
    await run(w, 1)
    expect(result(w).status).toBe("failed")
  })

  it("build_failed: error with the kind, no criteria, feed line about the build", async () => {
    const w = await secondTicket()
    w.artifacts.set(2, reportZip(withRun(fixture("build-failed.json"), 2)))
    await run(w, 2)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "build_failed", passed: 0, total: 0, criteria: [] })
    expect(w.activity.at(-1)?.kind).toBe("tests_build_failed")
    expect(w.byCode("SLOT-102").status).toBe("in_progress")
  })

  it("no_tests: error, feed line says the tests did not report", async () => {
    const w = await secondTicket()
    w.artifacts.set(3, reportZip(withRun(fixture("no-tests.json"), 3)))
    await run(w, 3)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "no_tests" })
    expect(w.activity.at(-1)?.kind).toBe("tests_no_report")
  })

  it("a valid report for another ticket does not grade this one (no_tests)", async () => {
    const w = await secondTicket()
    w.artifacts.set(4, reportZip(withRun(fixture("scaffold-only.json"), 4)))
    await run(w, 4)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "no_tests", criteria: [] })
  })
})

describe("grade run: no report", () => {
  const cases: [string, (w: World) => void][] = [
    ["no artifact", () => undefined],
    ["a broken zip", (w) => w.artifacts.set(7, new Uint8Array([1, 2, 3, 4]))],
    ["a zip without the file", (w) => w.artifacts.set(7, reportZip(fixture("failed.json"), "other.json"))],
    ["a zip above 256 KB", (w) => w.artifacts.set(7, zipSync({ "grade-report.json": strToU8(JSON.stringify({ pad: "x".repeat(300_000) })) }, { level: 0 }))],
    ["a file above 256 KB inside a small zip", (w) => w.artifacts.set(7, zipSync({ "grade-report.json": new Uint8Array(300_000) }))],
    ["an invalid schema", (w) => w.artifacts.set(7, reportZip(withRun(fixture("invalid-schema.json"), 7)))],
    ["a report for another commit", (w) => w.artifacts.set(7, reportZip(reportFor("failed.json", { head_sha: "deadbeef" })))],
    ["not json", (w) => w.artifacts.set(7, zipSync({ "grade-report.json": strToU8("not json") }))],
  ]
  it.each(cases)("%s -> error no_report", async (_name, prepare) => {
    const w = await secondTicket()
    prepare(w)
    await run(w, 7)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "no_report", criteria: [], passed: 0, total: 0 })
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 1, status: "in_progress" })
    expect(w.activity.at(-1)?.kind).toBe("tests_no_report")
  })

  it("more than 200 criteria is invalid", async () => {
    const w = await secondTicket()
    const criteria = Array.from({ length: 201 }, (_, i) => ({ id: `SLOT-102/API/AC${i}`, suite: "SLOT-102", kind: "api", title: "t", status: "passed", expected: null, got: null }))
    w.artifacts.set(7, reportZip(withRun(reportFor("failed.json", { criteria }), 7)))
    await run(w, 7)
    expect(result(w).error_kind).toBe("no_report")
  })

  it("a text above 200 characters makes the report invalid: no_report, not cut", async () => {
    const w = await secondTicket()
    const criteria = (fixture("failed.json").criteria as Record<string, unknown>[]).map((c) => (c.status === "failed" ? { ...c, got: "g".repeat(500) } : c))
    w.artifacts.set(7, reportZip(withRun(reportFor("failed.json", { criteria }), 7)))
    await run(w, 7)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "no_report", criteria: [] })
  })
})

describe("grade run: blocking", () => {
  it.each([".github/workflows/grade.yml", "tests/api/slot-102.test.ts"])("a PR that changes %s is not counted", async (path) => {
    const w = await secondTicket({ files: { 5: ["src/a.ts", path] } })
    w.artifacts.set(8, reportZip(withRun(fixture("failed.json"), 8)))
    await run(w, 8)
    expect(result(w)).toMatchObject({ status: "error", error_kind: null, block_reason: "tests_or_ci_modified", passed: 0, total: 0, criteria: [] })
    // Not an attempt, but the run is marked as handled.
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "in_progress", attempts: 0, last_run_id: 8, last_run_attempt: 1 })
    expect(w.activity.at(-1)?.kind).toBe("tests_blocked")
    // The report is downloaded to learn the PR number (the contract line "artifact is not downloaded" is outdated), but it is not used.
  })

  it.each(["package.json", "package-lock.json"])("a PR that changes %s in the root is not counted", async (path) => {
    const w = await secondTicket({ files: { 5: ["src/a.ts", path] } })
    await run(w, 8)
    expect(result(w)).toMatchObject({ status: "error", block_reason: "tests_or_ci_modified" })
    expect(w.byCode("SLOT-102").attempts).toBe(0)
  })

  it("a rename out of tests/ (previous path) blocks, a nested package.json does not", async () => {
    const renamed = await secondTicket({ files: { 5: ["src/new.ts", "tests/old.ts"] } })
    await run(renamed, 8)
    expect(result(renamed).block_reason).toBe("tests_or_ci_modified")
    const nested = await secondTicket({ files: { 5: ["docs/package.json"] } })
    nested.artifacts.set(8, reportZip(withRun(fixture("failed.json"), 8)))
    await run(nested, 8)
    expect(result(nested).block_reason).toBeNull()
  })

  it("a blocked run is handled once: a repeat (webhook or reconcile) adds no attempt and no second feed line", async () => {
    const w = await secondTicket({ files: { 5: ["tests/x.test.ts"] } })
    await run(w, 8)
    await run(w, 8)
    await run(w, 8, { run_attempt: 1 })
    expect(w.byCode("SLOT-102").attempts).toBe(0)
    expect(w.activity.filter((a) => a.kind === "tests_blocked")).toHaveLength(1)
    // the next attempt of the same run is a new event, and still not an attempt
    await run(w, 8, { run_attempt: 2 })
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, last_run_attempt: 2 })
    expect(w.activity.filter((a) => a.kind === "tests_blocked")).toHaveLength(2)
  })

  it("a green report does not pass a blocked PR", async () => {
    const w = await secondTicket({ files: { 5: ["tests/x.test.ts"] } })
    const criteria = (fixture("failed.json").criteria as Record<string, unknown>[]).map((c) => ({ ...c, status: "passed" }))
    w.artifacts.set(8, reportZip(withRun(reportFor("failed.json", { criteria }), 8)))
    await run(w, 8)
    expect(w.byCode("SLOT-102").status).toBe("in_progress")
  })

  it("files that merely look similar are fine", async () => {
    const w = await secondTicket({ files: { 5: ["src/tests/helper.ts", "docs/.github/x.md", "mytests/a.ts"] } })
    w.artifacts.set(8, reportZip(withRun(fixture("failed.json"), 8)))
    await run(w, 8)
    expect(result(w).block_reason).toBeNull()
  })
})

describe("grade run: forks, the current head and the report identity", () => {
  it("a report of another run id or attempt is no_report", async () => {
    const w = await secondTicket()
    w.artifacts.set(20, reportZip(withRun(fixture("failed.json"), 21)))
    await run(w, 20)
    expect(result(w).error_kind).toBe("no_report")
    w.artifacts.set(22, reportZip(withRun(fixture("failed.json"), 22, 2)))
    await run(w, 22)
    expect(result(w).error_kind).toBe("no_report")
  })

  it("an error of a report for another ticket is not taken as this ticket's error", async () => {
    const w = await secondTicket()
    w.artifacts.set(23, reportZip(withRun({ ...fixture("build-failed.json"), ticket: "SLOT-101" }, 23)))
    await run(w, 23)
    expect(result(w)).toMatchObject({ status: "error", error_kind: "no_tests" })
  })

  it("a run from a fork is ignored", async () => {
    const w = await secondTicket()
    w.artifacts.set(24, reportZip(withRun(fixture("failed.json"), 24)))
    await run(w, 24, { head_repository: { id: 555 } })
    expect(w.byCode("SLOT-102").attempts).toBe(0)
  })

  it("scenario A -> B: a run of commit A is not counted once B (with the workflow reverted) is the head", async () => {
    const w = await secondTicket({ files: { 5: ["src/a.ts"] } })
    // A changed grade.yml and produced a forged green report; B reverted the change, so the files at the head look clean.
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots", headSha: "commitB" }))
    w.artifacts.set(30, reportZip(withRun({ ...fixture("failed.json"), status: "passed", criteria: [] }, 30)))
    await run(w, 30) // run of HEAD (= A), webhook for B not processed yet
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, tests_result: null })
    expect(w.gh.listPullFilePaths).not.toHaveBeenCalled()
  })

  it("a run of the head that GitHub has but the database does not know yet is counted after the head is bound", async () => {
    const w = await secondTicket()
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots", headSha: "commitB" }))
    w.artifacts.set(31, reportZip(withRun({ ...fixture("failed.json"), head_sha: "commitB" }, 31)))
    await run(w, 31, { head_sha: "commitB" })
    expect(w.byCode("SLOT-102")).toMatchObject({ head_sha: "commitB", attempts: 1 })
  })

  describe("same-second conflict while binding the head of the run", () => {
    /** PR #5 is bound at HEAD; GitHub's first answer is commitB in the very same second as the recorded snapshot (conflict). */
    async function conflict() {
      const w = await secondTicket()
      const recorded = (await w.gh.getPull({ owner: "org", name: "r" }, 5))!.updatedAt
      const same = (over: Parameters<typeof openPull>[1] = {}) => openPull(5, { headRef: "slot-102-free-slots", updatedAt: recorded, ...over })
      w.artifacts.set(33, reportZip(withRun({ ...fixture("failed.json"), head_sha: "commitB" }, 33)))
      vi.mocked(w.gh.getPull).mockClear()
      vi.mocked(w.gh.getPull).mockResolvedValueOnce(same({ headSha: "commitB" }))
      return { w, same }
    }

    it("the PR is read again, linked with reread and the run is counted for the fresh head", async () => {
      const { w, same } = await conflict()
      w.pulls.set(5, same({ headSha: "commitB" })) // the re-read: still the same second, GitHub holds commitB
      await run(w, 33, { head_sha: "commitB" })
      expect(w.gh.getPull).toHaveBeenCalledTimes(2)
      expect(w.byCode("SLOT-102")).toMatchObject({ pr_number: 5, head_sha: "commitB", attempts: 1, last_run_id: 33 })
    })

    it("a re-read that shows the PR closed ignores the run and writes nothing", async () => {
      const { w, same } = await conflict()
      w.pulls.set(5, same({ headSha: "commitB", state: "closed" }))
      await run(w, 33, { head_sha: "commitB" })
      expect(w.gh.getPull).toHaveBeenCalledTimes(2)
      expect(w.byCode("SLOT-102")).toMatchObject({ pr_number: 5, head_sha: HEAD, attempts: 0, tests_result: null, last_run_id: null })
    })

    it("a re-read with another head than the run's ignores the run and writes nothing", async () => {
      const { w, same } = await conflict()
      w.pulls.set(5, same({ headSha: "commitC" }))
      await run(w, 33, { head_sha: "commitB" })
      expect(w.gh.getPull).toHaveBeenCalledTimes(2)
      expect(w.byCode("SLOT-102")).toMatchObject({ pr_number: 5, head_sha: HEAD, attempts: 0, tests_result: null })
    })
  })

  it("a run of a closed PR or a PR whose head is in a fork is not counted", async () => {
    const w = await secondTicket()
    w.artifacts.set(32, reportZip(withRun(fixture("failed.json"), 32)))
    w.pulls.set(5, openPull(5, { state: "closed" }))
    await run(w, 32)
    w.pulls.set(5, openPull(5, { headRepoId: 555 }))
    await run(w, 32)
    expect(w.byCode("SLOT-102").attempts).toBe(0)
  })
})

describe("grade run: which runs count", () => {
  it("a cancelled run is ignored", async () => {
    const w = await secondTicket()
    await run(w, 9, { conclusion: "cancelled" })
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, tests_result: null })
  })

  it("another workflow is ignored", async () => {
    const w = await secondTicket()
    await run(w, 9, { path: ".github/workflows/ci.yml" })
    expect(w.byCode("SLOT-102").attempts).toBe(0)
  })

  it("a path with a ref suffix is still the grade workflow", async () => {
    const w = await secondTicket()
    w.artifacts.set(9, reportZip(withRun(fixture("failed.json"), 9)))
    await run(w, 9, { path: ".github/workflows/grade.yml@refs/heads/main" })
    expect(w.byCode("SLOT-102").attempts).toBe(1)
  })

  it("the same run (id + attempt) again adds no attempt", async () => {
    const w = await secondTicket()
    w.artifacts.set(10, reportZip(withRun(fixture("failed.json"), 10)))
    await run(w, 10)
    await run(w, 10)
    await Promise.all([run(w, 10), run(w, 10)])
    expect(w.byCode("SLOT-102").attempts).toBe(1)
    expect(w.activity.filter((a) => a.kind === "tests_result")).toHaveLength(1)
  })

  it("a re-run (new attempt) of the same run id counts, an older one does not", async () => {
    const w = await secondTicket()
    w.artifacts.set(10, reportZip(withRun(fixture("failed.json"), 10)))
    await run(w, 10)
    w.artifacts.set(10, reportZip(withRun(fixture("failed.json"), 10, 2)))
    await run(w, 10, { run_attempt: 2 })
    await run(w, 10, { run_attempt: 1 })
    await run(w, 9)
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 2, last_run_attempt: 2 })
  })

  it("a run for an outdated head is ignored", async () => {
    const w = await secondTicket()
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots", headSha: "newsha" }))
    await ev(w, "pull_request", "synchronize", pullPayload(5, "slot-102-free-slots", "newsha"))
    w.artifacts.set(11, reportZip(withRun(fixture("failed.json"), 11)))
    await run(w, 11) // run of the old HEAD
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, tests_result: null, head_sha: "newsha" })
  })

  describe("the link between the run and the PR is proven by pull_request of the report", () => {
    const logged = () => vi.spyOn(console, "info").mockImplementation(() => {})
    const lines = (spy: ReturnType<typeof logged>) => spy.mock.calls.map((c) => c[0])
    const untouched = (w: World) => expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, tests_result: null, last_run_id: null })
    const send = async (w: World, id: number, pr: number, over: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) => {
      w.artifacts.set(id, reportZip(withRun(fixture("failed.json"), id, 1, pr, over)))
      await run(w, id, payload)
    }

    it("a report of another PR with the same commit counts for no ticket; the right report of the same commit still counts", async () => {
      const w = await secondTicket()
      const spy = logged()
      await send(w, 12, 9, {}, { head_branch: "slot-102-free-slots" })
      untouched(w)
      expect(w.byCode("SLOT-101").attempts).toBe(0)
      expect(lines(spy)).toContain(`[tickets] ${GRADE_RUN_PR_MISMATCH} run 12/1`)
      await send(w, 13, 5)
      expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 1, last_run_id: 13 })
      spy.mockRestore()
    })

    it("workflow_run.pull_requests is not evidence: an empty list does not refuse a right report, a wrong list does not help a wrong one", async () => {
      const w = await secondTicket()
      await send(w, 12, 9, {}, { pull_requests: [{ number: 5 }] })
      untouched(w)
      await send(w, 13, 5, {}, { pull_requests: [] })
      expect(w.byCode("SLOT-102").attempts).toBe(1)
    })

    it("a report with base_ref other than main is not counted", async () => {
      const w = await secondTicket()
      await send(w, 12, 5, { base_ref: "dev" })
      untouched(w)
    })

    it("a run with no ticket candidates is logged as grade_run_no_ticket", async () => {
      const w = await secondTicket()
      w.ticketRuns.get(w.byCode("SLOT-102").id)!.pr_number = null
      const spy = logged()
      await send(w, 12, 5)
      expect(lines(spy)).toContain(`[tickets] ${GRADE_RUN_NO_TICKET} run 12/1`)
      spy.mockRestore()
    })

    it("a run without a report does not roll back a valid result of the same PR and head", async () => {
      const w = await secondTicket()
      await send(w, 13, 5)
      vi.mocked(w.gh.getPull).mockClear()
      vi.mocked(w.gh.listPullFilePaths).mockClear()
      await run(w, 14)
      expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 1, last_run_id: 13 })
      expect(result(w)).toMatchObject({ status: "failed" })
      // decided before GitHub is asked: no PR read, no file list
      expect(w.gh.listPullFilePaths).not.toHaveBeenCalled()
      expect(w.gh.getPull).not.toHaveBeenCalled()
    })

    it("a report of schema /1 (no pull_request) is no_report", async () => {
      const w = await secondTicket()
      w.artifacts.set(12, reportZip({ ...withRun(fixture("failed.json"), 12), schema: "reactantlab.grade-report/1" }))
      await run(w, 12)
      expect(result(w)).toMatchObject({ status: "error", error_kind: "no_report" })
    })
  })

  it("an old report stays after a new commit but is no longer current", async () => {
    const w = await secondTicket()
    w.artifacts.set(13, reportZip(withRun(fixture("failed.json"), 13)))
    await run(w, 13)
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots", headSha: "newsha" }))
    await ev(w, "pull_request", "synchronize", pullPayload(5, "slot-102-free-slots", "newsha"))
    const t = w.byCode("SLOT-102")
    expect(t.tests_result?.head_sha).toBe(HEAD)
    expect(t.head_sha).toBe("newsha")
  })

  it("a GitHub error while reading files is thrown, so the delivery can be retried", async () => {
    const w = await secondTicket()
    vi.mocked(w.gh.listPullFilePaths).mockRejectedValueOnce(new Error("HTTP 502"))
    await expect(run(w, 14)).rejects.toThrow("502")
    expect(w.byCode("SLOT-102").attempts).toBe(0)
  })
})
