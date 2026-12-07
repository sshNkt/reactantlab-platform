import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { cardStateOf } from "@/lib/reviews/screen"
import { toViewRow } from "@/lib/reviews/row"
import type { CurrentReview } from "@/lib/reviews/read"
import { DbError } from "@/lib/tickets/errors"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { TicketStatus } from "@/lib/tickets/types"
import { asTestsResult } from "./criteria-view"
import type { TicketStatusStore } from "./ticket-status-handler"

type Db = ReturnType<typeof createAdminClient>

const STATUSES: readonly TicketStatus[] = ["locked", "open", "in_progress", "in_review", "done"]
/** Only what the status needs. `tests_result` is read whole (jsonb, the page shows its totals); no chat, notes or review text. */
const RUN_COLUMNS =
  "id, status, pr_number, head_sha, attempts, read_at, branch_pushed_at, pushed_at, merged_head_sha, merged_pr_number, tests_result, tickets!inner(code)"
/** Review columns without `comment` and `rubric_scores`. */
const REVIEW_COLUMNS = "id, head_sha, status, verdict, block_reason, ai_outcome, github_review_id, close_reason, updated_at, reused_from"

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}

/**
 * RL-55: the run the ticket page shows. Active (lowest sprint position without completed_at); when none is active, the last completed one
 * (highest sprint position), as `findRun` in load-sprint.ts: the merge of the last ticket completes the sprint, and the next run
 * appears only when the student starts it after the retro (`start_next_sprint`). Filtered by the user id, like the other reads.
 * Select: https://supabase.com/docs/reference/javascript/select
 */
async function lastFinishedRunId(db: Db, userId: string): Promise<string | null> {
  const { data, error } = await db.from("sprint_runs").select("id, sprints!inner(position)").eq("user_id", userId).not("repo_id", "is", null).not("completed_at", "is", null)
  if (error) fail("sprint_runs select", error)
  const runs = (data ?? []).flatMap((r) => {
    const s = r.sprints as { position: number } | { position: number }[] | null
    const position = Array.isArray(s) ? s[0]?.position : s?.position
    return typeof position === "number" ? [{ id: r.id as string, position }] : []
  })
  return runs.sort((a, b) => b.position - a.position)[0]?.id ?? null
}

/**
 * Read-only store of the status endpoint (service role, server only, every query scoped by the verified user id).
 * Select: https://supabase.com/docs/reference/javascript/select ; filter on an embedded table: https://supabase.com/docs/reference/javascript/using-filters
 */
export function createTicketStatusStore(db: Db = createAdminClient()): TicketStatusStore {
  return {
    async findTicketRun(userId, code) {
      // The same sprint run as the page shows (`findRun`): the active one, else the last completed one.
      const sprintRunId = (await createSupabaseTicketStore(db).findActiveSprintRunForUser(userId))?.id ?? (await lastFinishedRunId(db, userId))
      if (!sprintRunId) return null
      const { data, error } = await db
        .from("ticket_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .eq("sprint_run_id", sprintRunId)
        .eq("tickets.code", code)
        .maybeSingle()
      if (error) fail("ticket_runs select", error)
      if (!data) return null
      const row = data as unknown as Record<string, unknown> & { id: string }
      const status = STATUSES.find((s) => s === row.status)
      if (!status) return fail("ticket_runs select", { message: "unexpected status" })
      return {
        id: row.id,
        run: {
          status,
          pr_number: row.pr_number as number | null,
          head_sha: row.head_sha as string | null,
          attempts: row.attempts as number,
          read_at: row.read_at as string | null,
          branch_pushed_at: row.branch_pushed_at as string | null,
          pushed_at: row.pushed_at as string | null,
          merged_head_sha: row.merged_head_sha as string | null,
          merged_pr_number: row.merged_pr_number as number | null,
          tests_result: asTestsResult(row.tests_result),
        },
      }
    },
    async reviewStateForHead(userId, ticketRunId, headSha) {
      const { data, error } = await db.from("reviews").select(REVIEW_COLUMNS).eq("ticket_run_id", ticketRunId).eq("user_id", userId).eq("head_sha", headSha).maybeSingle()
      if (error) fail("reviews select", error)
      if (!data) return null
      // Same checks as the screens (a value outside the documented sets is a database error); the text columns are absent, so they are filled in empty.
      const r = toViewRow({ ...data, grade_run_id: null, grade_run_attempt: null, comment: null, rubric_scores: {} }, "reviews select")
      const review: CurrentReview = {
        id: r.id,
        headSha: r.head_sha,
        status: r.status,
        verdict: r.verdict,
        blockReason: r.block_reason,
        aiOutcome: r.ai_outcome,
        githubReviewId: r.github_review_id,
        reusedFrom: r.reused_from,
        closeReason: r.close_reason,
        updatedAt: r.updated_at,
        analysis: null,
      }
      return cardStateOf(review)
    },
  }
}
