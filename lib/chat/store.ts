import "server-only"
import { STALE_RESERVATION_MINUTES } from "@/lib/ai/config"
import { createAdminClient } from "@/lib/supabase/admin"
import { asTestsResult, criteriaRows, parseCriteria, type CriterionRow } from "@/lib/dashboard/criteria-view"
import { currentReport } from "@/lib/dashboard/ticket-view"
import { DbError } from "@/lib/tickets/errors"
import type { ChatHistoryItem } from "./prompt"

type Db = ReturnType<typeof createAdminClient>

export type ChatTicket = {
  id: string
  userId: string
  sprintRunId: string
  /** `ticket_runs.status`; a locked ticket has no chat. */
  status: string
  code: string
  title: string
  description: string
  /** Criteria of the ticket (our text) with their state; `detail` (expected/got from the student's CI output) is data and goes to the user part. */
  criteria: CriterionRow[]
  /** Red criteria of other suites from the report: their id and detail come from the student's CI output. */
  regressions: CriterionRow[]
  /** RL-17: `sprint_runs.access_revoked_at` is set (access taken away; every sprint run of the repository carries the mark): no chat, no AI call. */
  accessRevoked?: boolean
}

export interface ChatStore {
  /** The ticket run if it exists AND belongs to the user; null otherwise (the caller cannot tell the two apart). */
  getTicket(userId: string, ticketRunId: string): Promise<ChatTicket | null>
  /** `personas.voice` of Kai, or null when there is no such row. */
  getKaiVoice(): Promise<string | null>
  /** The last `limit` messages of the ticket, oldest first; only the rows of `userId` (RL-50: a second guard next to the verified ticket run). */
  listHistory(userId: string, ticketRunId: string, limit: number): Promise<ChatHistoryItem[]>
  /** The student's message and Kai's answer, in one insert, in this order. Returns the id of the student's message (null if the store did not return it). */
  addExchange(row: { userId: string; ticketRunId: string; userText: string; kaiText: string }): Promise<string | null>
  /** Successful chat calls of the ticket (the limit counts them). */
  usedMessages(userId: string, ticketRunId: string): Promise<number>
  /** A chat call of the ticket that was reserved and not finished (and is not stale). */
  hasChatInFlight(userId: string, ticketRunId: string): Promise<boolean>
  /**
   * Newest first: status and counts of the last `limit` entries of the feed kinds `tests_result` (a counted run) and `tests_blocked` (a blocked run:
   * `blocked: true`, not red). Build failures and runs without a report are not among them.
   */
  recentTestRuns(userId: string, ticketRunId: string, limit: number): Promise<RecentTestRun[]>
  /** A canned message of Kai, written once per `dedupeKey`. True = added. */
  addKaiNote(row: { userId: string; ticketRunId: string; text: string; dedupeKey: string }): Promise<boolean>
}

/** One entry of `recentTestRuns`; a blocked run has no counts that matter and is never red. */
export type RecentTestRun = { passed: number; total: number; status: string | null; blocked?: boolean }

/** Explicit columns: the reviewer notes of the ticket are never selected here. */
export const CHAT_TICKET_COLUMNS =
  "id, user_id, sprint_run_id, status, pr_number, head_sha, merged_head_sha, merged_pr_number, tests_result, tickets!inner(code, title, description, acceptance_criteria), sprint_runs!inner(access_revoked_at)"

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}
const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null))

export function createSupabaseChatStore(db: Db = createAdminClient()): ChatStore {
  return {
    async getTicket(userId, ticketRunId) {
      const { data, error } = await db.from("ticket_runs").select(CHAT_TICKET_COLUMNS).eq("id", ticketRunId).eq("user_id", userId).maybeSingle()
      if (error) fail("ticket_runs select", error)
      if (!data) return null
      const t = one(data.tickets as { code: string; title: string | null; description: string; acceptance_criteria: unknown }[] | { code: string; title: string | null; description: string; acceptance_criteria: unknown })
      if (!t) return null
      const report = currentReport({
        head_sha: data.head_sha as string | null,
        pr_number: data.pr_number as number | null,
        tests_result: asTestsResult(data.tests_result),
        merged_head_sha: data.merged_head_sha as string | null,
        merged_pr_number: data.merged_pr_number as number | null,
      })
      const own = parseCriteria(t.acceptance_criteria)
      const rows = criteriaRows(own, report)
      return {
        id: data.id as string,
        userId: data.user_id as string,
        sprintRunId: data.sprint_run_id as string,
        status: data.status as string,
        code: t.code,
        title: t.title ?? t.code,
        description: t.description,
        // criteriaRows puts the ticket's own criteria first and the regressions after them.
        criteria: rows.slice(0, own.length),
        regressions: rows.slice(own.length),
        accessRevoked: Boolean(one(data.sprint_runs as { access_revoked_at: string | null }[] | { access_revoked_at: string | null } | null)?.access_revoked_at),
      }
    },
    async getKaiVoice() {
      const { data, error } = await db.from("personas").select("voice").eq("name", "Kai").limit(1).maybeSingle()
      if (error) fail("personas select", error)
      return typeof data?.voice === "string" && data.voice.trim() !== "" ? data.voice : null
    },
    async listHistory(userId, ticketRunId, limit) {
      const { data, error } = await db
        .from("chat_messages")
        .select("role, content")
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(limit)
      if (error) fail("chat_messages select", error)
      return (data ?? [])
        .flatMap((r): ChatHistoryItem[] => (r.role === "user" || r.role === "kai") && typeof r.content === "string" ? [{ role: r.role, content: r.content }] : [])
        .reverse()
    },
    async addExchange(row) {
      const at = Date.now()
      const { data, error } = await db
        .from("chat_messages")
        .insert([
          { user_id: row.userId, ticket_run_id: row.ticketRunId, role: "user", content: row.userText, created_at: new Date(at).toISOString() },
          { user_id: row.userId, ticket_run_id: row.ticketRunId, role: "kai", content: row.kaiText, created_at: new Date(at + 1).toISOString() },
        ])
        .select("id, role")
      if (error) fail("chat_messages insert", error)
      const mine = (data ?? []).find((m) => m.role === "user")
      return typeof mine?.id === "string" ? mine.id : null
    },
    async usedMessages(userId, ticketRunId) {
      const { count, error } = await db
        .from("ai_calls")
        .select("id", { count: "exact", head: true })
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("purpose", "chat")
        .eq("status", "ok")
      if (error) fail("ai_calls count", error)
      return count ?? 0
    },
    async hasChatInFlight(userId, ticketRunId) {
      const since = new Date(Date.now() - STALE_RESERVATION_MINUTES * 60_000).toISOString()
      const { count, error } = await db
        .from("ai_calls")
        .select("id", { count: "exact", head: true })
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .eq("purpose", "chat")
        .eq("status", "reserved")
        .gt("created_at", since)
      if (error) fail("ai_calls count", error)
      return (count ?? 0) > 0
    },
    async recentTestRuns(userId, ticketRunId, limit) {
      const { data, error } = await db
        .from("activity")
        .select("kind, params")
        .eq("ticket_run_id", ticketRunId)
        .eq("user_id", userId)
        .in("kind", ["tests_result", "tests_blocked"])
        .order("created_at", { ascending: false })
        .limit(limit)
      if (error) fail("activity select", error)
      return (data ?? []).flatMap((r): RecentTestRun[] => {
        if (r.kind === "tests_blocked") return [{ passed: 0, total: 0, status: null, blocked: true }]
        const p = (r.params ?? {}) as Record<string, unknown>
        return typeof p.passed === "number" && typeof p.total === "number" ? [{ passed: p.passed, total: p.total, status: typeof p.status === "string" ? p.status : null }] : []
      })
    },
    async addKaiNote(row) {
      const { data, error } = await db
        .from("chat_messages")
        .upsert(
          { user_id: row.userId, ticket_run_id: row.ticketRunId, role: "kai", content: row.text, dedupe_key: row.dedupeKey },
          { onConflict: "ticket_run_id,dedupe_key", ignoreDuplicates: true },
        )
        .select("id")
      if (error) fail("chat_messages insert", error)
      return (data?.length ?? 0) > 0
    },
  }
}
