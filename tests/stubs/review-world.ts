import { vi } from "vitest"
import type { CallAiParams, CallAiResult } from "@/lib/ai/call-ai"
import { sha256Hex } from "@/lib/reviews/hash"
import { previousFromScores, type PreviousReview, type TicketContent } from "@/lib/reviews/rubrics"
import { stubReviewPrompt } from "./review-prompt"
import type { PullInfo } from "@/lib/tickets/github"
import type { TestsResult } from "@/lib/tickets/types"
import type { PullReview, ReviewDeps, ReviewPatch, ReviewRow, ReviewStore, ReviewTicket, ReviewViewRow, UpsertReviewInput } from "@/lib/reviews/types"

export const HEAD = "ab".repeat(20)
export const HEAD2 = "cd".repeat(20)
export const BOT_ID = 777
export const baseContent: TicketContent = {
  code: "SLOT-101",
  title: "Services page",
  description: "The Services page shows archived services.",
  acceptanceCriteria: [{ id: "SLOT-101/API/AC1", text: "`GET /api/services` → 200 with all active services." }],
  reviewNotes: "Reference: one line in `lib/services.ts`.",
}
export const DIFF = "diff --git a/x b/x\n+one\n"

export const testsResult = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1, status: "passed", error_kind: null, block_reason: null, passed: 3, total: 3, head_sha: HEAD, pr_number: 5, ticket: "SLOT-101",
  run: { id: 900, attempt: 1, url: null, completed_at: "2027-01-12T09:00:00Z" }, criteria: [], ...over,
})

export const baseTicket = (over: Partial<ReviewTicket> = {}): ReviewTicket => ({
  id: "t1", userId: "u1", code: "SLOT-101", sprintRunId: "sr1", status: "in_review", prNumber: 5, headSha: HEAD, testsResult: testsResult(), repo: "org/repo", repoId: 1, ...over,
})

/** Replays the SQL of review_upsert_for_grade and claim_review (supabase/migrations/20261129120000_rl09_reviews.sql) in memory. */
export function memoryReviewStore(clock: { now: number } = { now: Date.parse("2027-01-12T10:00:00Z") }) {
  const rows = new Map<string, ReviewRow>()
  const tickets = new Map<string, ReviewTicket>()
  const contents = new Map<string, TicketContent | null>()
  const hooks: { beforeUpdate?: () => void } = {}
  let seq = 0
  const iso = () => new Date(clock.now).toISOString()
  const copy = (r: ReviewRow): ReviewRow => ({ ...r, rubric_scores: { ...r.rubric_scores } })
  const ticketTypes = new Map<string, string>()
  const activities = new Map<string, { kind: string; ticket: string; ticketRunId: string }>()
  /** As the SQL: a done approve of a code_review ticket is closed with 'kai_pr'; a new grade resets the reason. */
  const closeOf = (i: UpsertReviewInput): ReviewRow["close_reason"] => (i.status === "done" && i.verdict === "approve" && ticketTypes.get(i.ticketRunId) === "code_review" ? "kai_pr" : null)
  const find = (runId: string, sha: string) => [...rows.values()].find((r) => r.ticket_run_id === runId && r.head_sha === sha)

  const store: ReviewStore = {
    async upsertForGrade(i: UpsertReviewInput) {
      const existing = find(i.ticketRunId, i.headSha)
      if (!existing) {
        const row: ReviewRow = {
          id: `r${++seq}`, user_id: i.userId, ticket_run_id: i.ticketRunId, head_sha: i.headSha, grade_run_id: i.gradeRunId, grade_run_attempt: i.gradeRunAttempt,
          status: i.status, ai_outcome: null, diff_hash: null, reused_from: null, comment: null, rubric_scores: {}, verdict: i.verdict, block_reason: i.blockReason,
          github_review_id: null, close_reason: closeOf(i), ai_call_id: null, attempts: 0, lease_until: null, lease_token: null, updated_at: iso(), created_at: iso(),
        }
        rows.set(row.id, row)
        return copy(row)
      }
      const newer = i.gradeRunId > (existing.grade_run_id ?? -1) || (i.gradeRunId === (existing.grade_run_id ?? -1) && i.gradeRunAttempt > (existing.grade_run_attempt ?? -1))
      if (newer) {
        // github_review_id, comment, diff_hash and ai_* are left alone, as in the SQL.
        Object.assign(existing, {
          verdict: i.verdict, block_reason: i.blockReason, grade_run_id: i.gradeRunId, grade_run_attempt: i.gradeRunAttempt,
          status: i.status, close_reason: closeOf(i), lease_until: null, lease_token: null, attempts: 0, updated_at: iso(),
        })
      }
      return copy(existing)
    },
    async claim(id, leaseSeconds) {
      const r = rows.get(id)
      if (!r || r.status !== "pending" || (r.lease_until !== null && Date.parse(r.lease_until) >= clock.now)) return null
      r.lease_until = new Date(clock.now + leaseSeconds * 1000).toISOString()
      r.lease_token = `token-${++seq}`
      r.attempts += 1
      r.updated_at = iso()
      return copy(r)
    },
    async update(id, token, patch: ReviewPatch) {
      hooks.beforeUpdate?.()
      const r = rows.get(id)
      if (!r || r.lease_token !== token || r.status !== "pending") return false
      Object.assign(r, patch, { updated_at: iso() })
      return true
    },
    async recordApproved(ticket, headSha) {
      const key = `review_approved:${ticket.id}:${headSha}`
      if (!activities.has(key)) activities.set(key, { kind: "review_approved", ticket: ticket.code, ticketRunId: ticket.id })
    },
    async listEarlierAnalyses(userId, ticketRunId, excludeIds, limit) {
      return [...rows.values()]
        .filter((x) => x.user_id === userId && x.ticket_run_id === ticketRunId && !excludeIds.includes(x.id) && x.status === "done" && x.verdict === "approve" && x.ai_outcome === "ok" && x.comment !== null)
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
        .slice(0, limit)
        .map((x) => ({ id: x.id, updatedAt: x.updated_at, rubricScores: x.rubric_scores }))
    },
    async setLeaseUntil(id, token, until) {
      const r = rows.get(id)
      if (!r || r.lease_token !== token || r.status !== "pending") return false
      r.lease_until = until.toISOString()
      return true
    },
    async findReusable(userId, ticketRunId, diffHash, excludeId) {
      const r = [...rows.values()].find((x) => x.user_id === userId && x.ticket_run_id === ticketRunId && x.diff_hash === diffHash && x.id !== excludeId && (x.ai_outcome === "ok" || x.ai_outcome === "reused") && x.comment !== null)
      return r ? copy(r) : null
    },
    async findPaidError(userId, ticketRunId, diffHash, excludeId) {
      return [...rows.values()].some((x) => x.user_id === userId && x.ticket_run_id === ticketRunId && x.diff_hash === diffHash && x.id !== excludeId && x.ai_outcome === "error" && x.ai_call_id !== null)
    },
    async loadTicket(userId, id) {
      const t = tickets.get(id)
      return t && t.userId === userId ? { ...t } : null
    },
    async loadTicketContent(userId, id) {
      if (tickets.get(id)?.userId !== userId) return null
      return contents.has(id) ? (contents.get(id) ?? null) : baseContent
    },
    async findPreviousAnalysis(userId, ticketRunId, excludeId): Promise<PreviousReview | null> {
      const done = [...rows.values()]
        .filter((x) => x.user_id === userId && x.ticket_run_id === ticketRunId && x.id !== excludeId && x.status === "done" && (x.ai_outcome === "ok" || x.ai_outcome === "reused"))
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      for (const r of done) {
        const p = previousFromScores(r.rubric_scores)
        if (p) return p
      }
      return null
    },
    async listPendingIds(limit) {
      return [...rows.values()].filter((r) => r.status === "pending" && (r.lease_until === null || Date.parse(r.lease_until) < clock.now)).slice(0, limit).map((r) => r.id)
    },
    async findForHead(userId, ticketRunId, headSha) {
      const r = find(ticketRunId, headSha)
      if (!r || r.user_id !== userId) return null
      const view: ReviewViewRow = {
        id: r.id, head_sha: r.head_sha, grade_run_id: r.grade_run_id, grade_run_attempt: r.grade_run_attempt, status: r.status, verdict: r.verdict,
        block_reason: r.block_reason, ai_outcome: r.ai_outcome, comment: r.comment, rubric_scores: r.rubric_scores, github_review_id: r.github_review_id, close_reason: r.close_reason, updated_at: r.updated_at, reused_from: r.reused_from,
      }
      return view
    },
  }
  return { store, rows, tickets, contents, ticketTypes, activities, clock, hooks }
}

export type MemoryReviewStore = ReturnType<typeof memoryReviewStore>

export const openPr = (over: Partial<PullInfo> = {}): PullInfo => ({
  number: 5, state: "open", merged: false, mergedAt: null, title: "Work", headRef: "slot-101-fix", headSha: HEAD, baseRef: "main", headRepoId: 1, baseRepoId: 1, createdAt: null, updatedAt: "2027-01-12T09:00:00Z", ...over,
})

/** Puts a pending review for the base ticket and returns its id (the ticket is stored in the memory store too). */
export async function seedPending(m: MemoryReviewStore, over: Partial<ReviewRow> = {}, ticket: Partial<ReviewTicket> = {}): Promise<string> {
  m.tickets.set("t1", baseTicket(ticket))
  const row = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 900, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })
  Object.assign(m.rows.get(row.id)!, over)
  return row.id
}

export function fakeReviewDeps(m: MemoryReviewStore, opts: { pull?: PullInfo | null; diff?: string | "too_large"; reviews?: PullReview[]; ai?: CallAiResult; env?: Record<string, string | undefined> } = {}) {
  const calls = { approve: [] as { commitId: string; body: string | null }[], getPull: 0, getDiff: 0, listReviews: 0 }
  const ai = vi.fn(async (params: CallAiParams): Promise<CallAiResult> => (void params, opts.ai ?? { kind: "ok", text: "Nice work.", callId: "call-1", provider: "anthropic" }))
  const state = { pull: opts.pull === undefined ? openPr() : opts.pull, diff: opts.diff ?? DIFF, reviews: opts.reviews ?? [] }
  const deps: ReviewDeps = {
    live: true,
    store: m.store,
    github: {
      async getPull() {
        calls.getPull++
        return state.pull
      },
      async getDiff() {
        calls.getDiff++
        return state.diff === "too_large" ? { kind: "too_large" } : { kind: "ok", text: state.diff }
      },
      async listReviews() {
        calls.listReviews++
        return state.reviews
      },
      async approve(_repo, _n, commitId, body) {
        calls.approve.push({ commitId, body })
        return 4242
      },
    },
    bot: async () => ({ id: BOT_ID, slug: "reactantlab-test" }),
    prompt: stubReviewPrompt,
    callAi: ai,
    env: opts.env ?? {},
    now: () => new Date(m.clock.now),
  }
  return { deps, calls, ai, state }
}

export const hashOf = sha256Hex
