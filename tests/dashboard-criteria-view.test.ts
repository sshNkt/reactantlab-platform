import { describe, expect, it } from "vitest"
import { aiTipOf, asTestsResult, criteriaRows, formatClock, noticeOf, parseCriteria } from "@/lib/dashboard/criteria-view"
import type { TestsResult } from "@/lib/tickets/types"

const crit = (id: string, status: "passed" | "failed" | "skipped", expected: string | null = null, got: string | null = null) => ({
  id, suite: id.split("/")[0], kind: "api" as const, title: id, status, expected, got,
})
const report = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1, status: "failed", error_kind: null, block_reason: null, passed: 1, total: 2, head_sha: "h1", pr_number: 5, ticket: "SLOT-102",
  run: { id: 1, attempt: 1, url: "https://github.com/o/r/actions/runs/1", completed_at: "2027-01-12T14:32:00Z" },
  criteria: [crit("SLOT-102/API/AC1", "passed"), crit("SLOT-102/API/AC2", "failed", "200 []", "500")], ...over,
})
const own = [{ id: "SLOT-102/API/AC1", text: "one" }, { id: "SLOT-102/API/AC2", text: "two" }, { id: "SLOT-102/API/AC3", text: "three" }]

describe("criteriaRows", () => {
  it("matches criteria with the report by id", () => {
    const rows = criteriaRows(own, report())
    expect(rows.map((r) => r.state)).toEqual(["passed", "failed", "not-run"])
    expect(rows[1].detail).toBe("expected 200 [], got 500")
    expect(rows[0].detail).toBeNull()
  })
  it("shows every criterion as not run without a current report", () => {
    expect(criteriaRows(own, null).map((r) => r.state)).toEqual(["not-run", "not-run", "not-run"])
  })
  it("under a blocked report every criterion of the ticket is not counted, and no regression rows are added", () => {
    const blocked = report({ status: "error", block_reason: "secret_in_code", criteria: [], passed: 0, total: 0 })
    const rows = criteriaRows(own, blocked)
    expect(rows.map((r) => r.state)).toEqual(["not-counted", "not-counted", "not-counted"])
    expect(rows.map((r) => r.text)).toEqual(["one", "two", "three"])
    expect(rows.every((r) => r.detail === null)).toBe(true)
    // even a (malformed) blocked report that carries results is not read
    const withResults = report({ block_reason: "tests_or_ci_modified", criteria: [crit("SLOT-102/API/AC1", "passed"), crit("SLOT-101/API/AC1", "failed", "a", "b")] })
    expect(criteriaRows(own, withResults)).toHaveLength(3)
    expect(criteriaRows(own, withResults).every((r) => r.state === "not-counted")).toBe(true)
  })
  it("a report without a block is read as before", () => {
    expect(criteriaRows(own, report({ block_reason: null })).map((r) => r.state)).toEqual(["passed", "failed", "not-run"])
  })
  it("shows skipped criteria", () => {
    expect(criteriaRows(own, report({ criteria: [crit("SLOT-102/API/AC1", "skipped")] }))[0].state).toBe("skipped")
  })
  it("adds red criteria of other suites as rows with their id", () => {
    const rows = criteriaRows(own, report({ criteria: [crit("SLOT-101/API/AC1", "failed", "a", "b"), crit("SLOT-101/API/AC2", "passed")] }))
    expect(rows).toHaveLength(4)
    expect(rows[3]).toEqual({ id: "SLOT-101/API/AC1", text: "SLOT-101/API/AC1", state: "failed", detail: "expected a, got b" })
  })
})

describe("noticeOf", () => {
  const err = (error_kind: TestsResult["error_kind"], over: Partial<TestsResult> = {}) => report({ status: "error", error_kind, criteria: [], ...over })
  it("has no notice without a report or for a normal result", () => {
    expect(noticeOf(null, "SLOT-102", "SLOT")).toBeNull()
    expect(noticeOf(report(), "SLOT-102", "SLOT")).toBeNull()
  })
  it("maps each error kind to its text", () => {
    expect(noticeOf(err("build_failed"), "SLOT-102", "SLOT")).toEqual({ text: "The project doesn't build. Fix the build and push again.", hard: false })
    expect(noticeOf(err("no_tests"), "SLOT-102", "SLOT")?.text).toBe("No tests ran for this ticket. Name your branch slot-102-… and push again.")
    for (const kind of ["no_report", "server_failed", "unknown_ticket", "internal"] as const) {
      expect(noticeOf(err(kind), "SLOT-102", "SLOT")?.text).toBe("Tests didn't run. Push again or view logs on GitHub.")
    }
  })
  it("treats a block as the only hard notice", () => {
    expect(noticeOf(err(null, { block_reason: "tests_or_ci_modified" }), "SLOT-102", "SLOT")).toMatchObject({ hard: true })
  })
})

describe("parsers", () => {
  it("parseCriteria drops malformed items", () => {
    expect(parseCriteria([{ id: "a", text: "b" }, { id: 1 }, null, "x"])).toEqual([{ id: "a", text: "b" }])
    expect(parseCriteria({})).toEqual([])
  })
  it("asTestsResult accepts a stored result and rejects other shapes", () => {
    expect(asTestsResult(report())).not.toBeNull()
    expect(asTestsResult({ status: "weird" })).toBeNull()
    expect(asTestsResult(null)).toBeNull()
  })
  it("formatClock formats HH:MM in the given zone", () => {
    expect(formatClock("2027-01-12T14:32:00Z", "UTC")).toBe("14:32")
    expect(formatClock("2027-01-12T14:32:00Z", "Asia/Tokyo")).toBe("23:32")
    expect(formatClock("2027-01-12T00:05:00Z", "UTC")).toBe("00:05")
  })
})

describe("noticeOf with a digit in the prefix", () => {
  const err = (error_kind: TestsResult["error_kind"]) => report({ status: "error", error_kind, criteria: [] })
  it("builds the branch hint from the project prefix and the number after the last hyphen", () => {
    expect(noticeOf(err("no_tests"), "AB1-102", "AB1")?.text).toBe("No tests ran for this ticket. Name your branch ab1-102-… and push again.")
  })
})

describe("aiTipOf", () => {
  it("is null for null, undefined, empty and blank", () => {
    expect(aiTipOf(null)).toBeNull()
    expect(aiTipOf(undefined)).toBeNull()
    expect(aiTipOf("")).toBeNull()
    expect(aiTipOf("  \n ")).toBeNull()
  })
  it("returns the trimmed text", () => {
    expect(aiTipOf(" Ask for the edge cases first. ")).toBe("Ask for the edge cases first.")
  })
})
