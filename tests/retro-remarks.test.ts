import { describe, expect, it } from "vitest"
import { anaRemark, buildRemarks, kaiRemark, noorRemark, reviewFacts, type RemarkTicket, type ReviewFactRow } from "@/lib/retro/remarks"
import { countQuestions } from "@/lib/retro/facts"

const t = (code: string, position: number, over: Partial<RemarkTicket> = {}): RemarkTicket => ({ code, position, type: "feature", redRuns: 0, hasFinalReview: true, firstReviewHadNotes: false, blocked: false, ...over })

describe("Ana", () => {
  it("1: a block comes first, with the first blocked ticket, even when other reviews had notes", () => {
    const tickets = [t("SLOT-103", 3, { blocked: true }), t("SLOT-102", 2, { blocked: true }), t("SLOT-101", 1, { firstReviewHadNotes: true })]
    expect(anaRemark(tickets)).toBe("SLOT-102 got blocked. The checks are there to catch that early: read the block reason before you push again.")
  })
  it("1: a blocked ticket counts even without a final review of Ana", () => {
    expect(anaRemark([t("SLOT-101", 1, { blocked: true, hasFinalReview: false })])).toContain("SLOT-101 got blocked.")
  })
  it("2: the first ticket whose first review had notes", () => {
    const tickets = [t("SLOT-101", 1), t("SLOT-103", 3, { firstReviewHadNotes: true }), t("SLOT-102", 2, { firstReviewHadNotes: true })]
    expect(anaRemark(tickets)).toBe("I left notes on SLOT-102 and you fixed them. That's how review is meant to work.")
  })
  it("3: every first review without notes", () => {
    expect(anaRemark([t("SLOT-101", 1), t("SLOT-102", 2)])).toBe("Every pull request this sprint passed my first review without notes.")
  })
  it("3: a ticket without a final review does not count, and does not spoil the clean sprint", () => {
    expect(anaRemark([t("SLOT-101", 1), t("SLOT-102", 2, { hasFinalReview: false })])).toContain("Every pull request")
  })
  it("4: no review of Ana at all (Kai's PR, no AI review)", () => {
    expect(anaRemark([t("SLOT-101", 1, { hasFinalReview: false }), t("SLOT-102", 2, { hasFinalReview: false })])).toBe("I didn't review anything this sprint. The tests did the job, and they're green.")
    expect(anaRemark([])).toContain("I didn't review anything")
  })
  it("notes of a ticket without a final review are not counted", () => {
    expect(anaRemark([t("SLOT-101", 1, { hasFinalReview: false, firstReviewHadNotes: true })])).toContain("I didn't review anything")
  })
})

describe("Kai", () => {
  it("1: the ticket with the most red runs, 3 or more", () => {
    expect(kaiRemark([t("SLOT-101", 1, { redRuns: 3 }), t("SLOT-102", 2, { redRuns: 5 }), t("SLOT-103", 3, { redRuns: 1 })])).toBe("SLOT-102 took 5 red runs. Run the tests locally first; it's faster than waiting for CI.")
  })
  it("1: a tie goes to the smaller position", () => {
    expect(kaiRemark([t("SLOT-103", 3, { redRuns: 4 }), t("SLOT-102", 2, { redRuns: 4 })])).toContain("SLOT-102 took 4 red runs.")
  })
  it("1: three on one ticket is enough, whatever the total", () => {
    expect(kaiRemark([t("SLOT-101", 1, { redRuns: 3 })])).toContain("SLOT-101 took 3 red runs.")
  })
  it("2: the total when no ticket has 3 (2 + 2 is a total of 4)", () => {
    expect(kaiRemark([t("SLOT-101", 1, { redRuns: 2 }), t("SLOT-102", 2, { redRuns: 2 })])).toBe("4 red runs this sprint, and every one ended green. That's normal.")
  })
  it("2: n = 1 has its own text", () => {
    expect(kaiRemark([t("SLOT-101", 1), t("SLOT-102", 2, { redRuns: 1 })])).toBe("1 red run this sprint, and it ended green. That's normal.")
  })
  it("red runs on a code_review ticket (PR of Kai) do not count", () => {
    const review = t("SLOT-202", 2, { type: "code_review", redRuns: 5 })
    expect(kaiRemark([t("SLOT-201", 1), review])).toContain("Not a single red run")
    expect(kaiRemark([t("SLOT-201", 1, { redRuns: 1 }), review])).toBe("1 red run this sprint, and it ended green. That's normal.")
    expect(kaiRemark([t("SLOT-201", 1, { redRuns: 3 }), review])).toContain("SLOT-201 took 3 red runs.")
  })
  it("3: no red runs", () => {
    expect(kaiRemark([t("SLOT-101", 1)])).toBe("Not a single red run this sprint. Keep running the tests before you push.")
    expect(kaiRemark([])).toContain("Not a single red run")
  })
})

describe("Noor", () => {
  it("has one text per sprint with the duration of the header", () => {
    expect(noorRemark(1, 1)).toBe("In 1 day, you gave clients the real service list, free times and booking with no double bookings. That's the core a salon needs.")
    expect(noorRemark(2, 3)).toBe("In 3 days, clients got to see, cancel and move their bookings without calling the salon. Fewer calls, fewer no-shows.")
  })
  it("has none for an unknown sprint", () => {
    expect(noorRemark(3, 2)).toBeNull()
  })
})

describe("buildRemarks", () => {
  it("is one reply per teammate in the order Ana, Kai, Noor", () => {
    const out = buildRemarks({ sprintPosition: 1, days: 2, tickets: [t("SLOT-101", 1)] })
    expect(out.map((r) => r.persona)).toEqual(["ana", "kai", "noor"])
  })
  it("is the same for the same data (nothing random, nothing stored)", () => {
    const input = { sprintPosition: 2, days: 4, tickets: [t("SLOT-201", 1, { redRuns: 3 })] }
    expect(buildRemarks(input)).toEqual(buildRemarks(input))
  })
})

const scores = (remarks: Array<{ rubric: string; text: string }>) => ({
  v: 1,
  summary: "ok",
  remarks,
  previous: false,
  rubrics: Object.fromEntries(["edge_cases", "structure", "readability", "robustness", "fits_codebase"].map((k) => [k, { level: "good", note: "" }])),
})
const row = (id: string, run: string, head: string, at: string, over: Partial<ReviewFactRow> = {}): ReviewFactRow => ({
  id, ticketRunId: run, headSha: head, status: "done", aiOutcome: "ok", blockReason: null, rubricScores: scores([]), createdAt: at, ...over,
})

describe("reviewFacts: what 'notes' means in the stored data", () => {
  const withNotes = scores([{ rubric: "edge_cases", text: "Check the empty list." }])
  it("the first review (oldest) decides: notes first, clean at the merged head -> notes", () => {
    const facts = reviewFacts([{ ticketRunId: "r1", headSha: "h2" }], [
      row("b", "r1", "h2", "2027-01-12T11:00:00Z"),
      row("a", "r1", "h1", "2027-01-12T10:00:00Z", { rubricScores: withNotes }),
    ])
    expect(facts.get("r1")).toEqual({ hasFinalReview: true, firstReviewHadNotes: true, blocked: false })
  })
  it("a clean first review and a later one with notes -> no notes (only the first one counts)", () => {
    const facts = reviewFacts([{ ticketRunId: "r1", headSha: "h2" }], [
      row("a", "r1", "h1", "2027-01-12T10:00:00Z"),
      row("b", "r1", "h2", "2027-01-12T11:00:00Z", { rubricScores: withNotes }),
    ])
    expect(facts.get("r1")?.firstReviewHadNotes).toBe(false)
  })
  it("a review at a head other than the merged one is not a final review", () => {
    expect(reviewFacts([{ ticketRunId: "r1", headSha: "h9" }], [row("a", "r1", "h1", "2027-01-12T10:00:00Z")]).get("r1")?.hasFinalReview).toBe(false)
  })
  it("pending, limit, error, stub and broken-record reviews are not Ana's", () => {
    const bad = [
      row("a", "r1", "h1", "2027-01-12T10:00:00Z", { status: "pending" }),
      row("b", "r1", "h1", "2027-01-12T10:00:00Z", { aiOutcome: "limit" }),
      row("c", "r1", "h1", "2027-01-12T10:00:00Z", { aiOutcome: null }),
      row("d", "r1", "h1", "2027-01-12T10:00:00Z", { rubricScores: {} }),
    ]
    expect(reviewFacts([{ ticketRunId: "r1", headSha: "h1" }], bad).get("r1")).toEqual({ hasFinalReview: false, firstReviewHadNotes: false, blocked: false })
  })
  it("a reused review counts", () => {
    expect(reviewFacts([{ ticketRunId: "r1", headSha: "h1" }], [row("a", "r1", "h1", "2027-01-12T10:00:00Z", { aiOutcome: "reused" })]).get("r1")?.hasFinalReview).toBe(true)
  })
  it("a block is found by tests_or_ci_modified only, per ticket run", () => {
    const facts = reviewFacts(
      [{ ticketRunId: "r1", headSha: null }, { ticketRunId: "r2", headSha: null }],
      [row("a", "r1", "h1", "2027-01-12T10:00:00Z", { aiOutcome: null, blockReason: "tests_or_ci_modified" }), row("b", "r2", "h1", "2027-01-12T10:00:00Z", { aiOutcome: null, blockReason: "tests_failed" })],
    )
    expect(facts.get("r1")?.blocked).toBe(true)
    expect(facts.get("r2")?.blocked).toBe(false)
  })
})

describe("Questions to Kai", () => {
  it("counts the user's own messages (role user) over the given ticket runs, with a count-only read", async () => {
    const calls: Array<[string, ...unknown[]]> = []
    const chain: Record<string, unknown> = {}
    const result = { count: 4, error: null }
    for (const m of ["select", "eq", "in"]) chain[m] = (...a: unknown[]) => (calls.push([m, ...a]), m === "in" ? Promise.resolve(result) : chain)
    const db = { from: (table: string) => (calls.push(["from", table]), chain) }
    expect(await countQuestions(db as never, "u1", ["r1", "r2", "r3"])).toBe(4)
    expect(calls).toContainEqual(["from", "chat_messages"])
    expect(calls).toContainEqual(["select", "id", { count: "exact", head: true }])
    expect(calls).toContainEqual(["eq", "role", "user"])
    expect(calls).toContainEqual(["eq", "user_id", "u1"])
    expect(calls).toContainEqual(["in", "ticket_run_id", ["r1", "r2", "r3"]])
  })
  it("is 0 when there are no messages and fails on a database error", async () => {
    const mk = (result: unknown) => {
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq"]) chain[m] = () => chain
      chain.in = () => Promise.resolve(result)
      return { from: () => chain } as never
    }
    expect(await countQuestions(mk({ count: null, error: null }), "u1", ["r1"])).toBe(0)
    await expect(countQuestions(mk({ count: null, error: { message: "x", code: "42501" } }), "u1", ["r1"])).rejects.toMatchObject({ code: "42501" })
  })
})
