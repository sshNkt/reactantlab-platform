import { describe, expect, it } from "vitest"
import { asTestsResult } from "@/lib/dashboard/criteria-view"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { ticketStatusOf } from "@/lib/dashboard/ticket-status"
import { createTicketStatusStore } from "@/lib/dashboard/ticket-status-store"
import { loadReviewScreen } from "@/lib/reviews/read"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { handleTicketStatus } from "@/lib/dashboard/ticket-status-handler"
import { HEAD, testsResult } from "./stubs/review-world"

type Row = Record<string, unknown>
type Tables = Record<string, Row[]>

/** A read-only stand-in of the supabase-js query builder over plain rows. Any write method does not exist, so a write would throw. */
function stubDb(tables: Tables) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])]
    const value = (row: Row, col: string): unknown => {
      const [head, tail] = col.split(".")
      return tail ? (row[head] as Row | undefined)?.[tail] : row[col]
    }
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => ((rows = rows.filter((r) => value(r, col) === v)), q),
      neq: (col: string, v: unknown) => ((rows = rows.filter((r) => value(r, col) !== v)), q),
      is: (col: string, v: unknown) => ((rows = rows.filter((r) => (value(r, col) ?? null) === v)), q),
      not: (col: string, _op: string, v: unknown) => ((rows = rows.filter((r) => (value(r, col) ?? null) !== v)), q),
      order: () => q,
      limit: () => q,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: rows, error: null }),
    }
    return q
  }
  return { from } as never
}

const USER = "u1"
const sprintRun: Row = {
  id: "sr1", user_id: USER, sprint_id: "s1", repo: "org/repo", repo_id: 1, current_day: 1, completed_at: null, created_at: "2027-01-12T08:00:00Z",
  sprints: { position: 1, projects: { ticket_prefix: "SLOT" } },
}
const runRow = (over: Row = {}): Row => ({
  id: "t1", user_id: USER, sprint_run_id: "sr1", ticket_id: "tk1", status: "in_progress", pr_number: 5, head_sha: HEAD, pr_branch: "slot-101", merged_head_sha: null,
  merged_pr_number: null, branch: "slot-101", read_at: "2027-01-12T08:30:00Z", branch_heads: {}, branch_pushed_at: "2027-01-12T08:40:00Z", pushed_at: "2027-01-12T08:50:00Z",
  attempts: 1, last_run_id: null, last_run_attempt: null, no_report_run_id: null, no_report_run_attempt: null, started_at: null, merged_at: null, tests_result: null,
  tickets: { code: "SLOT-101", position: 1, type: "bugfix", branch_name: "slot-101" }, ...over,
})
const reviewRow = (over: Row = {}): Row => ({
  id: "r1", user_id: USER, ticket_run_id: "t1", head_sha: HEAD, grade_run_id: 900, grade_run_attempt: 1, status: "pending", verdict: "approve", block_reason: null, ai_outcome: null,
  comment: null, rubric_scores: {}, github_review_id: null, close_reason: null, updated_at: "2027-01-12T10:00:00Z", reused_from: null, ...over,
})

/** The fingerprint the page computes (app/app/ticket/page.tsx) and the one the endpoint answers, over the same rows. */
async function both(run: Row, reviews: Row[], sprintRuns: Row[] = [sprintRun]) {
  const db = stubDb({ sprint_runs: sprintRuns, ticket_runs: [run], reviews })
  const [tr] = await createSupabaseTicketStore(db).listTicketRuns("sr1")
  const ticket = { ...tr, tests_result: asTestsResult(tr.tests_result) } as TicketItem
  const review = ticket.status !== "locked" && ticket.pr_number !== null ? await loadReviewScreen(createSupabaseReviewStore(db), USER, ticket) : undefined
  const page = ticketStatusOf(ticket, review?.state ?? { kind: "none" }, review?.recorded ?? true)
  const res = await handleTicketStatus(new Request("https://x.test/api/ticket-status?ticket=SLOT-101"), { getUserId: async () => USER, store: createTicketStatusStore(db) })
  return { page, endpoint: await res.json(), status: res.status }
}

const green = testsResult()
const cases: Array<[string, Row, Row[], boolean, boolean]> = [
  ["no PR", runRow({ pr_number: null, head_sha: null }), [], false, false],
  ["PR, not run yet", runRow(), [], true, false],
  ["report of an older commit", runRow({ tests_result: testsResult({ head_sha: "ef".repeat(20) }) }), [], true, false],
  ["red report", runRow({ tests_result: testsResult({ status: "failed" }) }), [reviewRow({ status: "done", verdict: "changes_requested", block_reason: "tests_failed" })], false, false],
  ["green, review pending", runRow({ tests_result: green }), [reviewRow()], true, true],
  ["green, no review row yet", runRow({ tests_result: green }), [], true, true],
  ["green, review approved", runRow({ tests_result: green, status: "in_review" }), [reviewRow({ status: "done", ai_outcome: "ok", comment: "c", github_review_id: 9 })], false, true],
  ["done", runRow({ tests_result: green, status: "done" }), [reviewRow({ status: "done", ai_outcome: "stub" })], false, false],
  ["locked", runRow({ status: "locked", pr_number: null, head_sha: null }), [], false, false],
]

describe("page and status endpoint agree on the same rows", () => {
  it.each(cases)("%s", async (_name, run, reviews, waiting, awaitingMerge) => {
    const { page, endpoint, status } = await both(run, reviews)
    expect(status).toBe(200)
    expect(endpoint).toEqual(page)
    expect(page.waiting).toBe(waiting)
    expect(page.awaitingMerge).toBe(awaitingMerge)
  })

  it("finished sprint (merge of the last ticket completed it, no active run): the endpoint finds the ticket in the last completed run, as the page", async () => {
    const finishedRun: Row = { ...sprintRun, completed_at: "2027-01-13T10:00:00Z" }
    const older: Row = { ...sprintRun, id: "sr0", completed_at: "2027-01-01T10:00:00Z", sprints: { position: 0, projects: { ticket_prefix: "SLOT" } } }
    const { page, endpoint, status } = await both(runRow({ tests_result: green, status: "done" }), [reviewRow({ status: "done", ai_outcome: "stub" })], [older, finishedRun])
    expect(status).toBe(200)
    expect(endpoint).toEqual(page)
    expect(page.awaitingMerge).toBe(false)
  })

  it("no run at all: 404", async () => {
    const db = stubDb({ sprint_runs: [], ticket_runs: [], reviews: [] })
    const res = await handleTicketStatus(new Request("https://x.test/api/ticket-status?ticket=SLOT-101"), { getUserId: async () => USER, store: createTicketStatusStore(db) })
    expect(res.status).toBe(404)
  })
})
