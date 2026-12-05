import { describe, expect, it, vi } from "vitest"
import { createReviewHooks, planReview, type GradeCounted } from "@/lib/reviews/on-grade"
import { currentReview, toCurrentReview } from "@/lib/reviews/read"
import { createReviewGithub } from "@/lib/reviews/github"
import type { ReviewViewRow } from "@/lib/reviews/types"
import type { TicketRun } from "@/lib/tickets/types"
import { evMirrored as ev, fixture, greenRun, HEAD as TICKET_HEAD, openPull, pullPayload, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"
import { HEAD, memoryReviewStore, testsResult } from "./stubs/review-world"

describe("planReview", () => {
  it.each([
    ["feature", testsResult(), { verdict: "approve", blockReason: null, status: "pending" }],
    ["bugfix", testsResult({ status: "failed" }), { verdict: "changes_requested", blockReason: "tests_failed", status: "done" }],
    ["bugfix", testsResult({ status: "error", block_reason: "tests_or_ci_modified" }), { verdict: "changes_requested", blockReason: "tests_or_ci_modified", status: "done" }],
    ["bugfix", testsResult({ status: "error", error_kind: "build_failed" }), { verdict: "changes_requested", blockReason: null, status: "done" }],
    ["code_review", testsResult(), { verdict: "approve", blockReason: null, status: "done" }],
    ["code_review", testsResult({ status: "failed" }), { verdict: "changes_requested", blockReason: "tests_failed", status: "done" }],
  ] as const)("%s %j", (type, result, plan) => {
    expect(planReview(type, result)).toEqual(plan)
  })
})

describe("the review record of a grade run (upsert semantics)", () => {
  const input = (over: Partial<ReturnType<typeof testsResult>> = {}, type = "feature") => ({ ticket: { id: "t1", type }, userId: "u1", result: testsResult(over) })
  const run = (id: number, attempt = 1) => ({ run: { id, attempt, url: null, completed_at: "x" } })

  it("creates a pending row and schedules it; a green SLOT-202-like ticket is done and not scheduled", async () => {
    const m = memoryReviewStore()
    const schedule = vi.fn()
    const hooks = createReviewHooks({ store: m.store, schedule })
    await hooks.onGradeCounted(input())
    expect([...m.rows.values()]).toHaveLength(1)
    expect(schedule).toHaveBeenCalledWith("r1")
    await hooks.onGradeCounted({ ...input(), ticket: { id: "t2", type: "code_review" } })
    expect(schedule).toHaveBeenCalledTimes(1)
    expect([...m.rows.values()].find((r) => r.ticket_run_id === "t2")).toMatchObject({ status: "done", verdict: "approve", ai_outcome: null })
  })

  it("a red run writes done / changes_requested / tests_failed and schedules nothing", async () => {
    const m = memoryReviewStore()
    const schedule = vi.fn()
    await createReviewHooks({ store: m.store, schedule }).onGradeCounted(input({ status: "failed" }))
    expect([...m.rows.values()][0]).toMatchObject({ status: "done", verdict: "changes_requested", block_reason: "tests_failed" })
    expect(schedule).not.toHaveBeenCalled()
  })

  it("a redelivery and an older run change nothing", async () => {
    const m = memoryReviewStore()
    const hooks = createReviewHooks({ store: m.store })
    await hooks.onGradeCounted(input())
    const row = [...m.rows.values()][0]
    Object.assign(row, { status: "done", github_review_id: 7 })
    await hooks.onGradeCounted(input())
    await hooks.onGradeCounted(input({ status: "failed", ...run(899) }))
    expect([...m.rows.values()]).toHaveLength(1)
    expect(row).toMatchObject({ status: "done", verdict: "approve", github_review_id: 7, grade_run_id: 900 })
  })

  it("a new attempt returns the row to pending, resets the claim and keeps github_review_id, comment and ai_*", async () => {
    const m = memoryReviewStore()
    const hooks = createReviewHooks({ store: m.store })
    await hooks.onGradeCounted(input())
    const row = [...m.rows.values()][0]
    Object.assign(row, { status: "done", github_review_id: 7, comment: "text", ai_outcome: "ok", diff_hash: "h", ai_call_id: "c", attempts: 2, lease_until: "2030-01-01T00:00:00Z", lease_token: "t" })
    await hooks.onGradeCounted(input(run(900, 2)))
    expect(row).toMatchObject({ status: "pending", attempts: 0, lease_until: null, lease_token: null, grade_run_attempt: 2, github_review_id: 7, comment: "text", ai_outcome: "ok", diff_hash: "h", ai_call_id: "c" })
    await hooks.onGradeCounted(input({ status: "failed", ...run(901) }))
    expect(row).toMatchObject({ status: "done", verdict: "changes_requested", block_reason: "tests_failed", github_review_id: 7 })
  })

  it("a failing store is logged with a code and does not throw", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    m.store.upsertForGrade = async () => {
      throw new Error("db password leaked")
    }
    await expect(createReviewHooks({ store: m.store }).onGradeCounted(input())).resolves.toBeUndefined()
    expect(String(err.mock.calls[0][0])).not.toContain("password")
    err.mockRestore()
  })

  it("backfill: a ticket in work with a result for its current head gets a record, once; others do not", async () => {
    const m = memoryReviewStore()
    const hooks = createReviewHooks({ store: m.store })
    const ticket = { id: "t1", user_id: "u1", type: "feature", status: "in_review", pr_number: 5, head_sha: HEAD, tests_result: testsResult() } as unknown as TicketRun
    await hooks.ensureForTicket(ticket)
    await hooks.ensureForTicket(ticket)
    expect(m.rows.size).toBe(1)
    await hooks.ensureForTicket({ ...ticket, id: "t2", head_sha: "ef".repeat(20) })
    await hooks.ensureForTicket({ ...ticket, id: "t3", status: "done" })
    await hooks.ensureForTicket({ ...ticket, id: "t4", tests_result: null })
    expect(m.rows.size).toBe(1)
  })
})

describe("processGradeRun calls the review hook", () => {
  async function ready() {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", TICKET_HEAD))
    return w
  }
  it("is called once per counted run with the result, never for a duplicate, and a throwing hook does not undo the grade", async () => {
    const w = await ready()
    const onGradeCounted = vi.fn(async (input: GradeCounted) => void input)
    w.deps.reviews = { onGradeCounted, ensureForTicket: async () => undefined }
    w.artifacts.set(1, reportZip(withRun(fixture("failed.json"), 1)))
    await ev(w, "workflow_run", "completed", workflowPayload(1))
    await ev(w, "workflow_run", "completed", workflowPayload(1))
    expect(onGradeCounted).toHaveBeenCalledTimes(1)
    expect(onGradeCounted.mock.calls[0][0]).toMatchObject({ userId: "u1", result: { status: "failed", run: { id: 1, attempt: 1 } }, ticket: { id: w.byCode("SLOT-102").id } })
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    w.deps.reviews = {
      onGradeCounted: async () => {
        throw new Error("boom")
      },
      ensureForTicket: async () => undefined,
    }
    greenRun(w, "SLOT-102", TICKET_HEAD, 2, 5)
    await ev(w, "workflow_run", "completed", workflowPayload(2))
    err.mockRestore()
    expect(w.byCode("SLOT-102").attempts).toBe(2)
  })
})

describe("createReviewGithub", () => {
  const repo = { owner: "org", name: "repo" }
  function setup() {
    const requests: { route: string; params: Record<string, unknown> }[] = []
    const client = {
      request: vi.fn(async (route: string, params: Record<string, unknown>) => {
        requests.push({ route, params })
        return { data: { id: 55 } }
      }),
    }
    return { gh: createReviewGithub(async () => client as never), requests }
  }
  it("sends commit_id equal to the given sha with APPROVE", async () => {
    const s = setup()
    expect(await s.gh.approve(repo, 5, HEAD, "text")).toBe(55)
    expect(s.requests).toHaveLength(1)
    expect(s.requests[0].route).toBe("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews")
    expect(s.requests[0].params).toMatchObject({ commit_id: HEAD, event: "APPROVE", pull_number: 5, body: "text" })
  })
  it.each(["", "abc", "AB".repeat(20), "zz".repeat(20), undefined as unknown as string])("refuses %j without a request", async (sha) => {
    const s = setup()
    await expect(s.gh.approve(repo, 5, sha, null)).rejects.toThrow()
    expect(s.requests).toEqual([])
  })
  it("reads the diff with the diff media type and maps 406 and big bodies to too_large", async () => {
    const calls: Record<string, unknown>[] = []
    const client = {
      request: async (_r: string, p: Record<string, unknown>) => {
        calls.push(p)
        return { data: "x".repeat(10) }
      },
    }
    const gh = createReviewGithub(async () => client as never)
    expect(await gh.getDiff(repo, 5, 100)).toEqual({ kind: "ok", text: "x".repeat(10) })
    expect(await gh.getDiff(repo, 5, 5)).toEqual({ kind: "too_large" })
    expect(calls[0].headers).toEqual({ accept: "application/vnd.github.diff" })
    const refused = createReviewGithub(async () => ({ request: async () => Promise.reject(Object.assign(new Error("x"), { status: 406 })) }) as never)
    expect(await refused.getDiff(repo, 5, 100)).toEqual({ kind: "too_large" })
  })
})

describe("currentReview", () => {
  const row = (over: Partial<ReviewViewRow> = {}): ReviewViewRow => ({
    id: "r1", head_sha: HEAD, grade_run_id: 900, grade_run_attempt: 1, status: "done", verdict: "approve", block_reason: null, ai_outcome: "ok", comment: "Ana says", rubric_scores: { a: 1 }, github_review_id: 3, close_reason: null, updated_at: "t", reused_from: null, ...over,
  })
  const ticket = { id: "t1", head_sha: HEAD, tests_result: testsResult() }

  it("hands out the analysis only for a done, approved, ok/reused review of the current grade run", () => {
    expect(toCurrentReview(row(), ticket).analysis).toEqual({ comment: "Ana says", rubricScores: { a: 1 } })
    expect(toCurrentReview(row({ ai_outcome: "reused" }), ticket).analysis).not.toBeNull()
    for (const over of [{ status: "pending" }, { ai_outcome: "stub" }, { ai_outcome: "limit" }, { ai_outcome: null }, { comment: null }, { grade_run_attempt: 2 }, { grade_run_id: 899 }] as const) {
      expect(toCurrentReview(row(over as Partial<ReviewViewRow>), ticket).analysis).toBeNull()
    }
  })
  it("a changes_requested review keeps its comment in the database but does not hand it out", () => {
    const stored = row({ verdict: "changes_requested", block_reason: "tests_failed" })
    const view = toCurrentReview(stored, ticket)
    expect(view.analysis).toBeNull()
    expect(JSON.stringify(view)).not.toContain("Ana says")
    expect(stored.comment).toBe("Ana says")
  })
  it("reads by the head of the ticket; no head or no record is null", async () => {
    const m = memoryReviewStore()
    expect(await currentReview(m.store, "u1", { ...ticket, head_sha: null })).toBeNull()
    expect(await currentReview(m.store, "u1", ticket)).toBeNull()
    await createReviewHooks({ store: m.store }).onGradeCounted({ ticket: { id: "t1", type: "feature" }, userId: "u1", result: testsResult() })
    expect(await currentReview(m.store, "u1", ticket)).toMatchObject({ status: "pending", analysis: null })
    expect(await currentReview(m.store, "u1", { ...ticket, head_sha: "ef".repeat(20) })).toBeNull()
  })
})
