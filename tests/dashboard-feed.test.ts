import { describe, expect, it } from "vitest"
import { feedEvent, feedEvents, type ActivityRow } from "@/lib/dashboard/feed"

const row = (kind: string, params: unknown, over: Partial<ActivityRow> = {}): ActivityRow => ({
  id: kind, kind, params, url: null, created_at: "2027-01-12T10:00:00Z", ...over,
})

describe("feedEvent", () => {
  it("renders each kind through the copy", () => {
    const cases: Array<[ActivityRow, string]> = [
      [row("sprint_started", { sprint: 1 }), "Sprint 1 started"],
      [row("joined", { repo: "org/slotly-x" }), "You joined org/slotly-x"],
      [row("branch_pushed", { ticket: "SLOT-102", branch: "slot-102-free-slots" }), "You pushed slot-102-free-slots"],
      [row("pr_opened", { ticket: "SLOT-102", pr: 3 }), "You opened PR #3 for SLOT-102"],
      [row("pr_not_linked", { ticket: "SLOT-103", pr: 4, after: "SLOT-102" }), "PR #4 isn't linked: SLOT-103 opens after SLOT-102"],
      [row("tests_result", { ticket: "SLOT-102", passed: 2, total: 3 }), "Tests: 2 of 3 passed on SLOT-102"],
      [row("tests_build_failed", { ticket: "SLOT-102" }), "Tests couldn't run on SLOT-102: the project doesn't build"],
      [row("tests_no_report", { ticket: "SLOT-102" }), "Tests didn't report on SLOT-102"],
      [row("tests_blocked", { ticket: "SLOT-102" }), "Tests not counted on SLOT-102: tests or CI changed"],
      [row("merged", { ticket: "SLOT-102" }), "SLOT-102 merged · ticket done"],
      [row("sprint_done", { sprint: 1 }), "Sprint 1 is done."],
    ]
    for (const [r, text] of cases) expect(feedEvent(r)?.text).toBe(text)
  })

  it("links a ticket event to the ticket page, even when it has an external url", () => {
    const e = feedEvent(row("pr_opened", { ticket: "SLOT-102", pr: 3 }, { url: "https://github.com/o/r/pull/3" }))
    expect(e?.href).toBe("/app/ticket?ticket=SLOT-102")
  })
  it("falls back to the stored url, then to Board / Retro for sprint events", () => {
    expect(feedEvent(row("joined", { repo: "o/r" }, { url: "https://github.com/o/r" }))?.href).toBe("https://github.com/o/r")
    expect(feedEvent(row("sprint_started", { sprint: 1 }))?.href).toBe("/app/board")
    expect(feedEvent(row("sprint_done", { sprint: 1 }))?.href).toBe("/app/retro")
  })
  it("follows only links into github.com", () => {
    expect(feedEvent(row("joined", { repo: "o/r" }, { url: "https://evil.example/x" }))?.href).toBeNull()
    expect(feedEvent(row("joined", { repo: "o/r" }, { url: "https://github.com.evil.example/x" }))?.href).toBeNull()
  })
  it("ignores a non-https url and a malformed ticket code", () => {
    expect(feedEvent(row("joined", { repo: "o/r" }, { url: "javascript:alert(1)" }))?.href).toBeNull()
    expect(feedEvent(row("merged", { ticket: "../x" }))?.href).toBeNull()
  })
  it("skips rows with missing params or an unknown kind", () => {
    expect(feedEvent(row("tests_result", { ticket: "SLOT-102" }))).toBeNull()
    expect(feedEvent(row("pr_opened", null))).toBeNull()
    expect(feedEvent(row("something_else", {}))).toBeNull()
  })
})

describe("feedEvents", () => {
  it("orders newest first and keeps 8", () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      row("merged", { ticket: `SLOT-${100 + i}` }, { id: `r${i}`, created_at: `2027-01-12T10:${String(i).padStart(2, "0")}:00Z` }),
    )
    const events = feedEvents(rows)
    expect(events).toHaveLength(8)
    expect(events[0].id).toBe("r9")
  })
})
