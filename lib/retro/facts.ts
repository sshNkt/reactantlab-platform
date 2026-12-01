// Reads of the facts of a sprint for the retro (questions to Kai, red runs, reviews); the database client is passed in, so tests give a stub.
import { isRedRun } from "@/lib/chat/red-run"
import type { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import { reviewFacts, type RemarkTicket, type ReviewFactRow } from "./remarks"

type Db = ReturnType<typeof createAdminClient>
export type RunRef = { id: string; code: string; position: number; type: string; head_sha: string | null }

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}

/** Questions of the student in the chat of the sprint's tickets (role user, closed tickets included). https://supabase.com/docs/reference/javascript/select (count, head) */
export async function countQuestions(db: Db, userId: string, ticketRunIds: string[]): Promise<number> {
  const { count, error } = await db.from("chat_messages").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("role", "user").in("ticket_run_id", ticketRunIds)
  if (error) fail("chat_messages count", error)
  return count ?? 0
}

/** Red runs per ticket run: feed rows `tests_result` (one per counted run) with status failed, the same test as the chat and the memory. */
export async function countRedRuns(db: Db, userId: string, ticketRunIds: string[]): Promise<Map<string, number>> {
  const { data, error } = await db.from("activity").select("ticket_run_id, params").eq("user_id", userId).eq("kind", "tests_result").in("ticket_run_id", ticketRunIds)
  if (error) fail("activity select", error)
  const red = new Map<string, number>()
  for (const a of data ?? []) {
    const p = (a.params ?? {}) as Record<string, unknown>
    if (typeof p.passed === "number" && typeof p.total === "number" && isRedRun({ passed: p.passed, total: p.total, status: typeof p.status === "string" ? p.status : null })) {
      const id = a.ticket_run_id as string
      red.set(id, (red.get(id) ?? 0) + 1)
    }
  }
  return red
}

async function loadReviewRows(db: Db, userId: string, ticketRunIds: string[]): Promise<ReviewFactRow[]> {
  // Explicit columns: no comment text, no ids of the model call.
  const { data, error } = await db.from("reviews").select("id, ticket_run_id, head_sha, status, ai_outcome, rubric_scores, created_at").eq("user_id", userId).in("ticket_run_id", ticketRunIds)
  if (error) fail("reviews select", error)
  return (data ?? []).map((r) => ({
    id: r.id as string,
    ticketRunId: r.ticket_run_id as string,
    headSha: r.head_sha as string,
    status: r.status as string,
    aiOutcome: (r.ai_outcome as string | null) ?? null,
    rubricScores: r.rubric_scores,
    createdAt: r.created_at as string,
  }))
}

/** Ticket runs that were ever blocked (any reason), from `ticket_blocks` (RL-30): the fact, not the last state of a review. https://supabase.com/docs/reference/javascript/select */
export async function loadBlockedRuns(db: Db, userId: string, ticketRunIds: string[]): Promise<Set<string>> {
  const { data, error } = await db.from("ticket_blocks").select("ticket_run_id").eq("user_id", userId).in("ticket_run_id", ticketRunIds)
  if (error) fail("ticket_blocks select", error)
  return new Set((data ?? []).map((r) => r.ticket_run_id as string))
}

/** Facts of the sprint for the replies of the team. */
export async function loadRemarkTickets(db: Db, userId: string, runs: RunRef[]): Promise<RemarkTicket[]> {
  const ids = runs.map((r) => r.id)
  const [reviews, red, blockedRuns] = await Promise.all([loadReviewRows(db, userId, ids), countRedRuns(db, userId, ids), loadBlockedRuns(db, userId, ids)])
  const facts = reviewFacts(runs.map((r) => ({ ticketRunId: r.id, headSha: r.head_sha })), reviews)
  return runs.map((r) => {
    const f = facts.get(r.id)
    return { code: r.code, position: r.position, type: r.type, redRuns: red.get(r.id) ?? 0, hasFinalReview: f?.hasFinalReview ?? false, firstReviewHadNotes: f?.firstReviewHadNotes ?? false, blocked: blockedRuns.has(r.id) }
  })
}
