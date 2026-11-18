import { describe, expect, it } from "vitest"
import { boardCards, currentReport, stepsOf, testsStateOf, typeKeyOf, uiStatusOf } from "@/lib/dashboard/ticket-view"
import type { TestsResult, TicketStatus } from "@/lib/tickets/types"

const report = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1, status: "passed", error_kind: null, block_reason: null, passed: 3, total: 3, head_sha: "h1", pr_number: 3, ticket: "SLOT-102",
  run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T14:32:00Z" }, criteria: [], ...over,
})
const run = (over: Record<string, unknown> = {}) => ({
  status: "in_progress" as TicketStatus, pr_number: null as number | null, head_sha: null as string | null, tests_result: null as TestsResult | null,
  read_at: null as string | null, branch_pushed_at: null as string | null, pushed_at: null as string | null, ...over,
})
const states = (r: ReturnType<typeof run>, viewing = false) => stepsOf(r, viewing).map((s) => s.state)

describe("uiStatusOf", () => {
  it.each<[TicketStatus, string]>([["locked", "todo"], ["open", "in-progress"], ["in_progress", "in-progress"], ["in_review", "in-review"], ["done", "done"]])(
    "%s -> %s", (status, ui) => expect(uiStatusOf(status)).toBe(ui),
  )
})

describe("typeKeyOf", () => {
  it("maps ticket types to label keys", () => {
    expect([typeKeyOf("bugfix"), typeKeyOf("feature"), typeKeyOf("code_review")]).toEqual(["bug-fix", "feature", "code-review"])
  })
})

describe("testsStateOf", () => {
  it("is null without a PR", () => expect(testsStateOf(run())).toBeNull())
  it("is running while there is no report", () => expect(testsStateOf(run({ pr_number: 3, head_sha: "h1" }))).toBe("running"))
  it("is running when the report belongs to an older head", () => {
    expect(testsStateOf(run({ pr_number: 3, head_sha: "h2", tests_result: report({ head_sha: "h1" }) }))).toBe("running")
  })
  it("is running when the head is not known yet", () => {
    expect(testsStateOf(run({ pr_number: 3, head_sha: null, tests_result: report() }))).toBe("running")
  })
  it.each([["passed", "passed"], ["failed", "failed"], ["error", "error"]] as const)("current %s report -> %s", (status, state) => {
    expect(testsStateOf(run({ pr_number: 3, head_sha: "h1", tests_result: report({ status }) }))).toBe(state)
  })
  it("is error for a block", () => {
    const blocked = report({ status: "error", block_reason: "tests_or_ci_modified", passed: 0, total: 0 })
    expect(testsStateOf(run({ pr_number: 3, head_sha: "h1", tests_result: blocked }))).toBe("error")
  })
  it("currentReport is null for a stale report", () => {
    expect(currentReport({ head_sha: "h2", pr_number: 3, tests_result: report() })).toBeNull()
  })
  it("currentReport is the report of the linked PR only: another PR's number, or none, is not current", () => {
    expect(currentReport({ head_sha: "h1", pr_number: 3, tests_result: report() })).not.toBeNull()
    expect(currentReport({ head_sha: "h1", pr_number: 4, tests_result: report() })).toBeNull()
    expect(currentReport({ head_sha: "h1", pr_number: 3, tests_result: report({ pr_number: undefined }) })).toBeNull()
    expect(currentReport({ head_sha: "h1", pr_number: 3, tests_result: report({ pr_number: null }) })).toBeNull()
    expect(testsStateOf(run({ pr_number: 4, head_sha: "h1", tests_result: report() }))).toBe("running")
  })
  it("after a merge without a pass the merged PR's number and head stand in", () => {
    const r = { head_sha: null, pr_number: null, merged_head_sha: "h1", merged_pr_number: 3, tests_result: report() }
    expect(currentReport(r)).not.toBeNull()
    expect(currentReport({ ...r, merged_pr_number: 9 })).toBeNull()
  })
})

describe("stepsOf", () => {
  it("ticks Read when the page is open and makes Branch current", () => {
    expect(states(run(), true)).toEqual(["done", "current", "todo", "todo", "todo", "todo"])
  })
  it("makes Read current before it was recorded", () => {
    expect(states(run())).toEqual(["current", "todo", "todo", "todo", "todo", "todo"])
  })
  it("follows the GitHub events", () => {
    const r = run({ read_at: "t", branch_pushed_at: "t", pushed_at: "t" })
    expect(states(r)).toEqual(["done", "done", "done", "current", "todo", "todo"])
    expect(states({ ...r, pr_number: 3, head_sha: "h1" })).toEqual(["done", "done", "done", "done", "current", "todo"])
  })
  it("marks Tests red for failed, error and blocked reports", () => {
    const base = run({ read_at: "t", branch_pushed_at: "t", pushed_at: "t", pr_number: 3, head_sha: "h1" })
    for (const tests_result of [report({ status: "failed" }), report({ status: "error" }), report({ status: "error", block_reason: "tests_or_ci_modified" })]) {
      expect(states({ ...base, tests_result })).toEqual(["done", "done", "done", "done", "failed", "todo"])
    }
  })
  it("ticks Tests for a green report and makes Merge current", () => {
    const r = run({ read_at: "t", branch_pushed_at: "t", pushed_at: "t", pr_number: 3, head_sha: "h1", tests_result: report() })
    expect(states(r)).toEqual(["done", "done", "done", "done", "done", "current"])
  })
  it("has all steps done for a done ticket and none for a locked one", () => {
    expect(states(run({ status: "done" }))).toEqual(Array(6).fill("done"))
    expect(states(run({ status: "locked" }), true)).toEqual(Array(6).fill("todo"))
  })
})

describe("boardCards", () => {
  it("names the previous ticket on a locked card and maps the columns", () => {
    const base = { type: "feature", head_sha: null, tests_result: null, pr_number: null }
    const cards = boardCards([
      { ...base, code: "SLOT-102", title: "b", position: 2, status: "locked" },
      { ...base, code: "SLOT-101", title: "a", position: 1, status: "in_progress", type: "bugfix", pr_number: 4, head_sha: "h1" },
    ])
    expect(cards.map((c) => c.code)).toEqual(["SLOT-101", "SLOT-102"])
    expect(cards[0]).toMatchObject({ column: "in-progress", type: "bug-fix", tests: "running", opensAfter: null })
    expect(cards[1]).toMatchObject({ column: "todo", tests: null, opensAfter: "SLOT-101" })
  })
})
