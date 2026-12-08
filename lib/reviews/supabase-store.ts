import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { TestsResult, TicketStatus } from "@/lib/tickets/types"
import { previousFromScores, toCriteria } from "./rubrics"
import { toRow, toViewRow } from "./row"
import type { ReviewStore, ReviewTicket } from "./types"

type Db = ReturnType<typeof createAdminClient>
type RunPart = { repo: string | null; repo_id: number | null; access_revoked_at?: string | null }

/** At most this many marked sprint runs / ticket runs are left out of one listing (a few cases in the beta; the worker closes any other it meets). */
const REVOKED_RUNS_CAP = 50
const REVOKED_TICKET_RUNS_CAP = 500

/** RL-17: ticket runs of the sprint runs that carry `access_revoked_at`. Reads: https://supabase.com/docs/reference/javascript/not , https://supabase.com/docs/reference/javascript/in */
async function revokedTicketRunIds(db: Db): Promise<string[]> {
  const runs = await db.from("sprint_runs").select("id").not("access_revoked_at", "is", null).limit(REVOKED_RUNS_CAP)
  if (runs.error) throw new DbError("sprint_runs select", runs.error.message, runs.error.code)
  const runIds = (runs.data ?? []).map((r) => r.id as string)
  if (runIds.length === 0) return []
  const tickets = await db.from("ticket_runs").select("id").in("sprint_run_id", runIds).limit(REVOKED_TICKET_RUNS_CAP)
  if (tickets.error) throw new DbError("ticket_runs select", tickets.error.message, tickets.error.code)
  return (tickets.data ?? []).map((t) => t.id as string)
}

const ROW_COLUMNS =
  "id, user_id, ticket_run_id, head_sha, grade_run_id, grade_run_attempt, status, ai_outcome, diff_hash, reused_from, comment, rubric_scores, verdict, block_reason, github_review_id, close_reason, ai_call_id, attempts, lease_until, lease_token, updated_at, created_at"
/** The columns the screens read: no lease, hash or user id. */
const VIEW_COLUMNS = "id, head_sha, grade_run_id, grade_run_attempt, status, verdict, block_reason, ai_outcome, comment, rubric_scores, github_review_id, close_reason, updated_at, reused_from"
const CONTENT_COLUMNS = "tickets!inner(code, title, description, acceptance_criteria, review_notes)"
const TICKET_COLUMNS = "id, user_id, sprint_run_id, status, pr_number, head_sha, tests_result, tickets!inner(code), sprint_runs!inner(repo, repo_id, access_revoked_at)"

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}

const one = <T>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : (v ?? undefined))

/** Documentation: rpc https://supabase.com/docs/reference/javascript/rpc , update https://supabase.com/docs/reference/javascript/update */
export function createSupabaseReviewStore(db: Db = createAdminClient(), now: () => Date = () => new Date()): ReviewStore {
  return {
    async upsertForGrade(i) {
      const { data, error } = await db.rpc("review_upsert_for_grade", {
        p_user_id: i.userId,
        p_ticket_run_id: i.ticketRunId,
        p_head_sha: i.headSha,
        p_grade_run_id: i.gradeRunId,
        p_grade_run_attempt: i.gradeRunAttempt,
        p_verdict: i.verdict,
        p_block_reason: i.blockReason,
        p_status: i.status,
      })
      if (error) fail("review_upsert_for_grade", error)
      return toRow(data, "review_upsert_for_grade")
    },
    async claim(id, leaseSeconds) {
      const { data, error } = await db.rpc("claim_review", { p_id: id, p_lease_seconds: leaseSeconds })
      if (error) fail("claim_review", error)
      const first = Array.isArray(data) ? data[0] : data
      return first ? toRow(first, "claim_review") : null
    },
    async update(id, leaseToken, patch) {
      const { data, error } = await db
        .from("reviews")
        .update({ ...patch, updated_at: now().toISOString() })
        .eq("id", id)
        .eq("lease_token", leaseToken)
        .eq("status", "pending")
        .select("id")
      if (error) fail("reviews update", error)
      return (data ?? []).length > 0
    },
    async recordApproved(ticket, headSha) {
      const { error } = await db.from("activity").insert({
        user_id: ticket.userId,
        sprint_run_id: ticket.sprintRunId,
        ticket_run_id: ticket.id,
        kind: "review_approved",
        params: { ticket: ticket.code },
        url: null,
        dedupe_key: `review_approved:${ticket.id}:${headSha}`,
      })
      // 23505 = unique violation: the line of this ticket run at this commit is already there.
      if (error && error.code !== "23505") fail("activity insert", error)
    },
    async listEarlierAnalyses(userId, ticketRunId, excludeIds, limit) {
      let query = db
        .from("reviews")
        .select("id, updated_at, rubric_scores")
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("status", "done")
        .eq("verdict", "approve")
        .eq("ai_outcome", "ok")
        .not("comment", "is", null)
      for (const id of excludeIds) query = query.neq("id", id)
      const { data, error } = await query.order("updated_at", { ascending: false }).limit(Math.max(1, Math.floor(limit)))
      if (error) fail("reviews select", error)
      return (data ?? []).map((r) => ({ id: r.id as string, updatedAt: r.updated_at as string, rubricScores: r.rubric_scores as unknown }))
    },
    async setLeaseUntil(id, leaseToken, until) {
      // Same guard as `update`. Documentation: https://supabase.com/docs/reference/javascript/update
      const { data, error } = await db
        .from("reviews")
        .update({ lease_until: until.toISOString(), updated_at: now().toISOString() })
        .eq("id", id)
        .eq("lease_token", leaseToken)
        .eq("status", "pending")
        .select("id")
      if (error) fail("reviews update", error)
      return (data ?? []).length > 0
    },
    async findReusable(userId, ticketRunId, diffHash, excludeId) {
      const { data, error } = await db
        .from("reviews")
        .select(ROW_COLUMNS)
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("diff_hash", diffHash)
        .in("ai_outcome", ["ok", "reused"])
        .not("comment", "is", null)
        .neq("id", excludeId)
        .order("updated_at", { ascending: false })
        .limit(1)
      if (error) fail("reviews select", error)
      return data && data.length > 0 ? toRow(data[0], "reviews select") : null
    },
    async findPaidError(userId, ticketRunId, diffHash, excludeId) {
      const { data, error } = await db
        .from("reviews")
        .select("id")
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("diff_hash", diffHash)
        .eq("ai_outcome", "error")
        .not("ai_call_id", "is", null)
        .neq("id", excludeId)
        .limit(1)
      if (error) fail("reviews select", error)
      return (data ?? []).length > 0
    },
    async loadTicket(userId, ticketRunId) {
      const { data, error } = await db.from("ticket_runs").select(TICKET_COLUMNS).eq("id", ticketRunId).eq("user_id", userId).maybeSingle()
      if (error) fail("ticket_runs select", error)
      if (!data) return null
      const raw = data as unknown as {
        id: string
        user_id: string
        sprint_run_id: string
        status: TicketStatus
        pr_number: number | null
        head_sha: string | null
        tests_result: TestsResult | null
        tickets: { code: string } | { code: string }[]
        sprint_runs: RunPart | RunPart[]
      }
      const ticket: ReviewTicket = {
        id: raw.id,
        userId: raw.user_id,
        sprintRunId: raw.sprint_run_id,
        code: one(raw.tickets)?.code ?? "",
        status: raw.status,
        prNumber: raw.pr_number,
        headSha: raw.head_sha,
        testsResult: raw.tests_result,
        repo: one(raw.sprint_runs)?.repo ?? null,
        repoId: one(raw.sprint_runs)?.repo_id ?? null,
        accessRevoked: Boolean(one(raw.sprint_runs)?.access_revoked_at),
      }
      return ticket
    },
    async listPendingIds(limit) {
      // RL-17: a repository whose access was taken away is archived; its reviews are not worked on (and the worker closes one it meets anyway).
      // Two plain reads instead of a nested embedded filter: the marked sprint runs, then their ticket runs, left out with `not ... in`
      // (https://supabase.com/docs/reference/javascript/not). The set is small (the owner deals with each case).
      const left = await revokedTicketRunIds(db)
      // Values inside .or(...) are double-quoted: https://docs.postgrest.org/en/stable/references/api/tables_views.html#reserved-characters
      let query = db
        .from("reviews")
        // RL-16: the reviews of a user whose deletion was confirmed are not worked on.
        .select("id, users!inner(deletion_started_at)")
        .is("users.deletion_started_at", null)
        .eq("status", "pending")
      if (left.length > 0) query = query.not("ticket_run_id", "in", `(${left.join(",")})`)
      const { data, error } = await query
        .or(`lease_until.is.null,lease_until.lt."${now().toISOString()}"`)
        .order("updated_at", { ascending: true })
        .limit(Math.max(1, Math.floor(limit)))
      if (error) fail("reviews select", error)
      return (data ?? []).map((r) => r.id as string)
    },
    async loadTicketContent(userId, ticketRunId) {
      // Service role, server only: review_notes never reaches the browser (the content tables have no RLS policies).
      const { data, error } = await db.from("ticket_runs").select(`id, ${CONTENT_COLUMNS}`).eq("id", ticketRunId).eq("user_id", userId).maybeSingle()
      if (error) fail("ticket_runs select", error)
      const t = one((data as { tickets?: unknown } | null)?.tickets) as Record<string, unknown> | undefined
      if (!t || typeof t.code !== "string" || typeof t.title !== "string" || typeof t.description !== "string") return null
      return {
        code: t.code,
        title: t.title,
        description: t.description,
        acceptanceCriteria: toCriteria(t.acceptance_criteria),
        reviewNotes: typeof t.review_notes === "string" && t.review_notes.trim() !== "" ? t.review_notes : null,
      }
    },
    async findPreviousAnalysis(userId, ticketRunId, excludeId) {
      const { data, error } = await db
        .from("reviews")
        .select("rubric_scores")
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("status", "done")
        .in("ai_outcome", ["ok", "reused"])
        .neq("id", excludeId)
        .order("updated_at", { ascending: false })
        .limit(5)
      if (error) fail("reviews select", error)
      for (const row of data ?? []) {
        const previous = previousFromScores(row.rubric_scores)
        if (previous) return previous
      }
      return null
    },
    async findForHead(userId, ticketRunId, headSha) {
      const { data, error } = await db.from("reviews").select(VIEW_COLUMNS).eq("ticket_run_id", ticketRunId).eq("user_id", userId).eq("head_sha", headSha).maybeSingle()
      if (error) fail("reviews select", error)
      return data ? toViewRow(data, "reviews select") : null
    },
  }
}
