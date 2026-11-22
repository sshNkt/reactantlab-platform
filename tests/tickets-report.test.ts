import { describe, expect, it } from "vitest"
import { ticketCodeFromBranch, ticketCodeFromTitle } from "@/lib/tickets/branch"
import { parseGradeReport, readReportFromZip } from "@/lib/tickets/report"
import { fixture, reportZip } from "./stubs/ticket-world"

describe("parseGradeReport", () => {
  it("accepts every valid fixture", () => {
    for (const name of ["passed", "failed", "build-failed", "no-tests", "scaffold-only"]) {
      expect(parseGradeReport(fixture(`${name}.json`)), name).not.toBeNull()
    }
  })
  it("rejects another schema version and wrong shapes", () => {
    expect(parseGradeReport(fixture("invalid-schema.json"))).toBeNull()
    expect(parseGradeReport(null)).toBeNull()
    expect(parseGradeReport([])).toBeNull()
    expect(parseGradeReport({ ...fixture("passed.json"), run: { id: "1", attempt: 1 } })).toBeNull()
    expect(parseGradeReport({ ...fixture("passed.json"), error: { kind: "weird", message: "" } })).toBeNull()
    expect(parseGradeReport({ ...fixture("passed.json"), criteria: [{ id: "x" }] })).toBeNull()
    expect(parseGradeReport({ ...fixture("passed.json"), head_sha: "" })).toBeNull()
  })
  it("does not use the status field", () => {
    const parsed = parseGradeReport({ ...fixture("failed.json"), status: "passed" })
    expect(parsed).not.toBeNull()
    expect("status" in (parsed as object)).toBe(false)
  })
})

const base = () => fixture("failed.json")
const crit = (over: Record<string, unknown>) => ({ ...(base().criteria as Record<string, unknown>[])[1], ...over })
const withCriteria = (...criteria: Record<string, unknown>[]) => ({ ...base(), criteria })
const without = (key: string) => {
  const copy = base()
  delete copy[key]
  return copy
}
const long = "x".repeat(201)

describe("parseGradeReport: the contract is strict", () => {
  it.each(["schema", "ticket", "head_sha", "tested_sha", "run", "suites", "status", "error", "started_at", "duration_ms", "criteria"])("rejects a report without %s", (key) => {
    expect(parseGradeReport(without(key))).toBeNull()
  })

  const wrong: Array<[string, Record<string, unknown>]> = [
    ["ticket is a number", { ticket: 102 }],
    ["head_sha is a number", { head_sha: 1 }],
    ["head_sha is empty", { head_sha: "" }],
    ["tested_sha is a number", { tested_sha: 5 }],
    ["tested_sha is empty", { tested_sha: "" }],
    ["tested_sha is too long", { tested_sha: "a".repeat(65) }],
    ["run is a string", { run: "1" }],
    ["run.id is 0", { run: { id: 0, attempt: 1 } }],
    ["run.id is a fraction", { run: { id: 1.5, attempt: 1 } }],
    ["run.attempt is missing", { run: { id: 1 } }],
    ["run.attempt is 0", { run: { id: 1, attempt: 0 } }],
    ["suites is a string", { suites: "scaffold" }],
    ["suites has a number", { suites: ["scaffold", 1] }],
    ["suites has an empty name", { suites: ["scaffold", ""] }],
    ["suites has a name above 200 characters", { suites: [long] }],
    ["status is unknown", { status: "green" }],
    ["status is a number", { status: 1 }],
    ["status error without an error", { status: "error", error: null }],
    ["status failed with an error", { status: "failed", error: { kind: "build_failed", message: "x" } }],
    ["started_at is a number", { started_at: 1736605925 }],
    ["started_at is not a date", { started_at: "yesterday" }],
    ["started_at is a date without time", { started_at: "2027-01-11" }],
    ["started_at has no zone", { started_at: "2027-01-11T14:32:05" }],
    ["started_at is not a real moment", { started_at: "2027-13-45T99:99:99Z" }],
    ["duration_ms is a string", { duration_ms: "23410" }],
    ["duration_ms is negative", { duration_ms: -1 }],
    ["duration_ms is a fraction", { duration_ms: 1.5 }],
    ["error is a string", { status: "error", error: "boom" }],
    ["error.kind is unknown", { status: "error", error: { kind: "weird", message: "x" } }],
    ["error.kind is no_report (known only to the platform, a report never carries it)", { status: "error", error: { kind: "no_report", message: "x" }, criteria: [] }],
    ["error.message is missing", { status: "error", error: { kind: "build_failed" } }],
    ["error.message is above 200 characters", { status: "error", error: { kind: "build_failed", message: long }, criteria: [] }],
    ["a build error with criteria", { status: "error", error: { kind: "build_failed", message: "x" } }],
    ["criteria is an object", { criteria: {} }],
    ["schema /1 (no link to a PR)", { schema: "reactantlab.grade-report/1" }],
    ["pull_request is missing", { pull_request: undefined }],
    ["pull_request.number is 0", { pull_request: { number: 0, base_ref: "main", base_sha: "b", head_sha: "77e6186a1b2c3d4e5f60718293a4b5c6d7e8f901" } }],
    ["pull_request.base_ref is empty", { pull_request: { number: 1, base_ref: "", base_sha: "b", head_sha: "77e6186a1b2c3d4e5f60718293a4b5c6d7e8f901" } }],
    ["pull_request.base_sha is above 64 characters", { pull_request: { number: 1, base_ref: "main", base_sha: "x".repeat(65), head_sha: "77e6186a1b2c3d4e5f60718293a4b5c6d7e8f901" } }],
    ["pull_request.head_sha differs from head_sha", { pull_request: { number: 1, base_ref: "main", base_sha: "b", head_sha: "other" } }],
    ["the suite in the id differs from the suite of the criterion", { criteria: [crit({ id: "scaffold/API/AC9" })] }],
    ["the suite of a criterion is not in suites", { suites: ["scaffold"] }],
    ["more than 200 criteria", { criteria: Array.from({ length: 201 }, (_, i) => crit({ id: `SLOT-102/API/AC${i + 1}` })) }],
  ]
  it.each(wrong)("rejects: %s", (_name, over) => {
    expect(parseGradeReport({ ...base(), ...over })).toBeNull()
  })

  it("accepts the maximum: 200 criteria, texts of exactly 200 characters", () => {
    const text = "x".repeat(200)
    const criteria = Array.from({ length: 200 }, (_, i) => crit({ id: `SLOT-102/API/AC${i + 1}`, expected: text, got: text }))
    expect(parseGradeReport({ ...base(), criteria, suites: [text, "SLOT-102"] })?.criteria).toHaveLength(200)
    expect(parseGradeReport({ ...base(), status: "error", error: { kind: "internal", message: text }, criteria: [] })?.error?.message).toHaveLength(200)
  })
  it("accepts an ISO time with a fraction and an offset", () => {
    expect(parseGradeReport({ ...base(), started_at: "2027-01-11T14:32:05.123+03:00" })).not.toBeNull()
  })
  it("keeps the status check independent of the value: the platform still derives it from criteria", () => {
    expect(parseGradeReport({ ...base(), status: "passed" })).not.toBeNull()
  })

  describe("criteria", () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ["id is missing", { id: undefined }],
      ["id is not <suite>/<API|UI>/AC<n>", { id: "SLOT-102-AC2" }],
      ["id is above 200 characters", { id: `${"s".repeat(200)}/API/AC1` }],
      ["suite is missing", { suite: undefined }],
      ["title is a number", { title: 7 }],
      ["title is empty", { title: "" }],
      ["title is above 200 characters", { title: long }],
      ["kind is unknown", { kind: "cli" }],
      ["kind does not match the id", { kind: "ui" }],
      ["status is unknown", { status: "pending" }],
      ["expected is a number", { expected: 200 }],
      ["expected is above 200 characters", { expected: long }],
      ["got is above 200 characters", { got: long }],
      ["got is an object", { got: {} }],
      ["duration_ms is negative", { duration_ms: -5 }],
      ["duration_ms is a string", { duration_ms: "412" }],
      ["expected is set on a passed criterion", { status: "passed" }],
    ]
    it.each(bad)("rejects: %s", (_name, over) => {
      expect(parseGradeReport(withCriteria(crit(over)))).toBeNull()
    })
    it("accepts a failed criterion without expected/got text (null) and a criterion without duration_ms", () => {
      expect(parseGradeReport(withCriteria(crit({ expected: null, got: null, duration_ms: undefined })))).not.toBeNull()
    })
  })
})

describe("parseGradeReport: the reference report", () => {
  it("a real report of the reference (run.id set to a real value) is accepted", () => {
    const report = parseGradeReport(fixture("reference.json"))
    expect(report).toMatchObject({ ticket: "SLOT-203", error: null })
    expect(report?.criteria.length).toBeGreaterThan(0)
  })
  it("what the generator writes: started_at with milliseconds, error.message empty, expected/got empty on a failure, unknown_ticket with no suites", () => {
    const failed = (base().criteria as Record<string, unknown>[]).map((c) => (c.status === "failed" ? { ...c, expected: "", got: "" } : c))
    expect(parseGradeReport({ ...base(), started_at: "2027-01-11T10:00:00.000Z", criteria: failed })).not.toBeNull()
    expect(parseGradeReport({ ...base(), status: "error", error: { kind: "unknown_ticket", message: "" }, suites: [], criteria: [] })).not.toBeNull()
  })
})

describe("readReportFromZip", () => {
  it("reads grade-report.json", () => {
    expect(readReportFromZip(reportZip(fixture("failed.json")))?.run).toEqual({ id: 44156966659, attempt: 1 })
  })
  it("returns null for garbage", () => {
    expect(readReportFromZip(new Uint8Array(10))).toBeNull()
  })
})

describe("ticket codes", () => {
  it("from a branch, any case, with or without refs/heads", () => {
    expect(ticketCodeFromBranch("refs/heads/slot-102-free-slots", "SLOT")).toBe("SLOT-102")
    expect(ticketCodeFromBranch("SLOT-103", "SLOT")).toBe("SLOT-103")
    expect(ticketCodeFromBranch("slot-1020", "SLOT")).toBe("SLOT-1020")
    expect(ticketCodeFromBranch("slotx-102", "SLOT")).toBeNull()
    expect(ticketCodeFromBranch("feature/slot-102", "SLOT")).toBeNull()
    expect(ticketCodeFromBranch(null, "SLOT")).toBeNull()
  })
  it("from a title", () => {
    expect(ticketCodeFromTitle("SLOT-102: free slots", "SLOT")).toBe("SLOT-102")
    expect(ticketCodeFromTitle("fix slot-101 and SLOT-102", "SLOT")).toBe("SLOT-101")
    expect(ticketCodeFromTitle("slot-1x", "SLOT")).toBeNull()
  })
  it("another project prefix", () => {
    expect(ticketCodeFromBranch("acme-12-login", "ACME")).toBe("ACME-12")
    expect(ticketCodeFromBranch("refs/heads/Acme-12", "ACME")).toBe("ACME-12")
    expect(ticketCodeFromTitle("ACME-12 Login", "ACME")).toBe("ACME-12")
    expect(ticketCodeFromBranch("slot-12-x", "ACME")).toBeNull()
    expect(ticketCodeFromTitle("SLOT-12 x", "ACME")).toBeNull()
  })
  it("an invalid prefix matches nothing and does not throw", () => {
    for (const bad of ["", "a.", ".*", "(", "A", "slot", "SLOT-", "TOOLONGPREFIX1", null, undefined]) {
      expect(ticketCodeFromBranch("slot-12-x", bad)).toBeNull()
      expect(ticketCodeFromBranch("a-12", bad)).toBeNull()
      expect(ticketCodeFromTitle("SLOT-12 x", bad)).toBeNull()
    }
  })
})
