import { describe, expect, it, vi } from "vitest"
import { AI_SHARE_CODES, MAX_ANSWER_LENGTH, parseFeedback, saveRetroFeedback, type FeedbackStore } from "@/lib/retro/feedback"
import { parseStartNextOutcome, startNextSprint, type StartNextOutcome } from "@/lib/retro/start-sprint"
import { shouldFocusAfterAnswer } from "@/lib/retro/focus"
import { dashboardCopy } from "@/lib/copy"

const RUN = "11111111-1111-4111-8111-111111111111"
const form = (over: Record<string, unknown> = {}) => ({ intent: "send", sprintRunId: RUN, useful: null, stuck: null, aiShare: null, learned: null, ...over })

describe("parseFeedback", () => {
  it("rejects Send with every answer empty or blank", () => {
    expect(parseFeedback(form())).toEqual({ ok: false })
    expect(parseFeedback(form({ useful: "   ", stuck: "", aiShare: "" }))).toEqual({ ok: false })
  })
  it("accepts one filled answer and trims text, empty ones become null", () => {
    expect(parseFeedback(form({ useful: "  tests  ", stuck: " " }))).toEqual({
      ok: true, sprintRunId: RUN, skipped: false, answers: { useful: "tests", stuck: null, ai_share: null, learned: null },
    })
  })
  it("accepts only the four AI share codes, alone is enough", () => {
    for (const code of AI_SHARE_CODES) expect(parseFeedback(form({ aiShare: code }))).toMatchObject({ ok: true })
    expect(parseFeedback(form({ aiShare: "0–25%" }))).toEqual({ ok: false })
    expect(parseFeedback(form({ useful: "x", aiShare: "100" }))).toEqual({ ok: false })
  })
  it("limits the text length", () => {
    expect(parseFeedback(form({ learned: "a".repeat(MAX_ANSWER_LENGTH) }))).toMatchObject({ ok: true })
    expect(parseFeedback(form({ learned: "a".repeat(MAX_ANSWER_LENGTH + 1) }))).toEqual({ ok: false })
    expect(parseFeedback(form({ learned: 5 }))).toEqual({ ok: false })
  })
  it("Skip needs no answers and drops anything typed", () => {
    expect(parseFeedback(form({ intent: "skip", useful: "typed", aiShare: "0-25" }))).toEqual({
      ok: true, sprintRunId: RUN, skipped: true, answers: { useful: null, stuck: null, ai_share: null, learned: null },
    })
  })
  it("rejects an unknown intent and a malformed run id", () => {
    expect(parseFeedback(form({ intent: "x", useful: "a" }))).toEqual({ ok: false })
    expect(parseFeedback(form({ sprintRunId: "not-a-uuid", useful: "a" }))).toEqual({ ok: false })
    expect(parseFeedback(form({ sprintRunId: null, useful: "a" }))).toEqual({ ok: false })
  })
  it("has one label per stored AI share code, in order", () => {
    expect(dashboardCopy.retro.aiShare).toHaveLength(AI_SHARE_CODES.length)
    expect(dashboardCopy.retro.aiShare[0]).toBe("0–25%")
  })
})

function feedbackStore(run: { user_id: string; completed_at: string | null } | null) {
  const rows: unknown[] = []
  const store: FeedbackStore = {
    getRun: vi.fn(async () => run),
    // like the real upsert with ignoreDuplicates: the first answer of a run stays
    insertFeedback: vi.fn(async (row) => {
      if (!rows.some((r) => (r as { sprint_run_id: string }).sprint_run_id === row.sprint_run_id)) rows.push(row)
    }),
  }
  return { store, rows }
}

describe("saveRetroFeedback", () => {
  const done = { user_id: "u1", completed_at: "2027-01-14T09:00:00Z" }
  it("saves Send for the owner of a finished run", async () => {
    const { store, rows } = feedbackStore(done)
    expect(await saveRetroFeedback(store, "u1", form({ useful: "docs", aiShare: "25-50" }))).toEqual({ status: "saved" })
    expect(rows).toEqual([{ user_id: "u1", sprint_run_id: RUN, skipped: false, useful: "docs", stuck: null, ai_share: "25-50", learned: null }])
  })
  it("saves Skip as an empty mark", async () => {
    const { store, rows } = feedbackStore(done)
    expect(await saveRetroFeedback(store, "u1", form({ intent: "skip" }))).toEqual({ status: "skipped" })
    expect(rows).toEqual([{ user_id: "u1", sprint_run_id: RUN, skipped: true, useful: null, stuck: null, ai_share: null, learned: null }])
  })
  it("a repeat is not an error and keeps the first answer", async () => {
    const { store, rows } = feedbackStore(done)
    await saveRetroFeedback(store, "u1", form({ useful: "first" }))
    expect(await saveRetroFeedback(store, "u1", form({ useful: "second" }))).toEqual({ status: "saved" })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ useful: "first" })
  })
  it("refuses another user's run, an unfinished run and a missing run, without writing", async () => {
    for (const run of [{ user_id: "u2", completed_at: done.completed_at }, { user_id: "u1", completed_at: null }, null]) {
      const { store, rows } = feedbackStore(run)
      expect(await saveRetroFeedback(store, "u1", form({ useful: "x" }))).toEqual({ status: "forbidden" })
      expect(rows).toHaveLength(0)
    }
  })
  it("does not even read the run for invalid input", async () => {
    const { store } = feedbackStore(done)
    expect(await saveRetroFeedback(store, "u1", form())).toEqual({ status: "invalid" })
    expect(store.getRun).not.toHaveBeenCalled()
  })
})

describe("startNextSprint", () => {
  it("calls the function, then ensureTicketRuns for the new run", async () => {
    const order: string[] = []
    const deps = {
      hasRevokedAccess: async () => false,
      startNext: vi.fn(async (): Promise<StartNextOutcome> => (order.push("rpc"), { ok: true, created: true, sprintRunId: "run-2" })),
      ensureTicketRuns: vi.fn(async () => void order.push("ensure")),
    }
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: true, sprintRunId: "run-2" })
    expect(deps.startNext).toHaveBeenCalledWith("u1")
    expect(deps.ensureTicketRuns).toHaveBeenCalledWith("run-2")
    expect(order).toEqual(["rpc", "ensure"])
  })
  it("a double click finds the same run and repeats only the idempotent steps", async () => {
    const deps = {
      hasRevokedAccess: async () => false,
      startNext: vi.fn(async (): Promise<StartNextOutcome> => ({ ok: true, created: false, sprintRunId: "run-2" })),
      ensureTicketRuns: vi.fn(async () => undefined),
    }
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: true, sprintRunId: "run-2" })
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: true, sprintRunId: "run-2" })
  })
  it("without a retro answer the database function says no_feedback and nothing else happens", async () => {
    const deps = { hasRevokedAccess: async () => false, startNext: vi.fn(async (): Promise<StartNextOutcome> => ({ ok: false, reason: "no_feedback" })), ensureTicketRuns: vi.fn() }
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: false })
    expect(deps.startNext).toHaveBeenCalledWith("u1")
    expect(deps.ensureTicketRuns).not.toHaveBeenCalled()
  })
  it("does nothing more when the function refuses", async () => {
    for (const reason of ["no_run", "not_completed", "last_sprint", "no_feedback"] as const) {
      const deps = { hasRevokedAccess: async () => false, startNext: vi.fn(async (): Promise<StartNextOutcome> => ({ ok: false, reason })), ensureTicketRuns: vi.fn(async () => undefined) }
      expect(await startNextSprint(deps, "u1")).toEqual({ ok: false })
      expect(deps.ensureTicketRuns).not.toHaveBeenCalled()
    }
  })
})

describe("parseStartNextOutcome", () => {
  it("reads both answers of start_next_sprint", () => {
    expect(parseStartNextOutcome({ ok: true, created: false, sprint_run_id: "r" })).toEqual({ ok: true, created: false, sprintRunId: "r" })
    expect(parseStartNextOutcome({ ok: false, reason: "last_sprint" })).toEqual({ ok: false, reason: "last_sprint" })
  })
  it("throws on anything unexpected", () => {
    for (const bad of [null, [], "x", {}, { ok: true }, { ok: true, created: true }, { ok: false, reason: "other" }]) {
      expect(() => parseStartNextOutcome(bad)).toThrow()
    }
  })
})

describe("focus after the answer", () => {
  it("moves after Send and after Skip when the answer was submitted on this page", () => {
    expect(shouldFocusAfterAnswer(true, "sent")).toBe(true)
    expect(shouldFocusAfterAnswer(true, "skipped")).toBe(true)
  })
  it("does not move on a plain load with the answer already stored, nor while the form is still shown", () => {
    expect(shouldFocusAfterAnswer(false, "sent")).toBe(false)
    expect(shouldFocusAfterAnswer(false, "skipped")).toBe(false)
    expect(shouldFocusAfterAnswer(true, "none")).toBe(false)
  })
})
