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
  it("does not read the status field", () => {
    const parsed = parseGradeReport({ ...fixture("failed.json"), status: "passed" })
    expect(parsed).not.toBeNull()
    expect("status" in (parsed as object)).toBe(false)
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
