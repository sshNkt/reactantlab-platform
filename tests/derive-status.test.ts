import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { deriveStatus, type GradeReportLike } from "@/lib/grading/derive-status"

const load = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/grade-report", name), "utf8")) as GradeReportLike & { status: string }

describe("deriveStatus on fixtures", () => {
  it("passed: ticket suite has passed criteria and no failed", () => {
    expect(deriveStatus(load("passed.json"))).toEqual({ status: "passed" })
  })
  it("failed: one failed criterion", () => {
    expect(deriveStatus(load("failed.json"))).toEqual({ status: "failed" })
  })
  it("error from the reference is taken as is", () => {
    expect(deriveStatus(load("build-failed.json"))).toEqual({ status: "error", kind: "build_failed" })
  })
  it("no_tests: all criteria of the ticket are skipped", () => {
    const report = load("no-tests.json")
    expect(report.criteria.some((c) => c.status === "passed")).toBe(true) // scaffold and SLOT-101 passed
    expect(deriveStatus({ ...report, error: null })).toEqual({ status: "error", kind: "no_tests" })
    expect(deriveStatus(report)).toEqual({ status: "error", kind: "no_tests" })
  })
  it("ticket null: the scaffold is the current suite", () => {
    const report = load("scaffold-only.json")
    expect(deriveStatus(report)).toEqual({ status: "passed" })
    expect(deriveStatus({ ...report, criteria: report.criteria.map((c) => ({ ...c, status: "skipped" as const })) })).toEqual({
      status: "error",
      kind: "no_tests",
    })
  })
  it("ignores the status field of the report", () => {
    expect(deriveStatus({ ...load("failed.json"), status: "passed" } as GradeReportLike)).toEqual({ status: "failed" })
  })
  it("failed only in a past suite while the current suite passed is failed", () => {
    const report = load("passed.json")
    const criteria = [...report.criteria, { suite: "SLOT-101", status: "failed" as const }]
    expect(report.criteria.some((c) => c.suite === report.ticket && c.status === "passed")).toBe(true)
    expect(deriveStatus({ ...report, criteria })).toEqual({ status: "failed" })
  })
  it("an error from the reference wins over the criteria", () => {
    const report = load("passed.json")
    const error = { kind: "internal" as const, message: "x" }
    expect(deriveStatus({ ...report, error })).toEqual({ status: "error", kind: "internal" })
  })
  it("no criteria at all is no_tests", () => {
    expect(deriveStatus({ ticket: "SLOT-101", error: null, criteria: [] })).toEqual({ status: "error", kind: "no_tests" })
  })
})
