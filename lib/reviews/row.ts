import { DbError } from "@/lib/tickets/errors"
import type { AiOutcome, BlockReason, CloseReason, ReviewRow, ReviewStatus, ReviewVerdict, ReviewViewRow } from "./types"

const STATUSES: readonly ReviewStatus[] = ["pending", "done"]
const VERDICTS: readonly ReviewVerdict[] = ["approve", "changes_requested"]
const OUTCOMES: readonly AiOutcome[] = ["ok", "reused", "limit", "budget", "error", "too_large", "stub"]
const CLOSES: readonly CloseReason[] = ["gave_up", "stale", "kai_pr"]
const BLOCKS: readonly BlockReason[] = ["tests_failed", "tests_or_ci_modified", "secret_in_code", "diff_outside_ticket"]

const bad = (what: string, column: string): never => {
  throw new DbError(what, `unexpected value in column ${column}`)
}

type Raw = Record<string, unknown>

const str = (r: Raw, c: string, what: string): string => (typeof r[c] === "string" ? (r[c] as string) : bad(what, c))
const strOrNull = (r: Raw, c: string, what: string): string | null => (r[c] === null || r[c] === undefined ? null : str(r, c, what))
const oneOf = <T extends string>(r: Raw, c: string, allowed: readonly T[], what: string): T => (allowed.includes(r[c] as T) ? (r[c] as T) : bad(what, c))
// bigint comes back as a number from PostgREST (GitHub ids and run ids stay far below 2^53); a numeric string is accepted too.
const numOrNull = (r: Raw, c: string, what: string): number | null => {
  if (r[c] === null || r[c] === undefined) return null
  const n = Number(r[c])
  return Number.isFinite(n) ? n : bad(what, c)
}

const asRaw = (raw: unknown, what: string): Raw =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Raw) : bad(what, "(row)")

/** The columns the screens read, checked one by one: a value outside the documented sets is a database error, not a cast. */
export function toViewRow(raw: unknown, what: string): ReviewViewRow {
  const r = asRaw(raw, what)
  const scores = r.rubric_scores
  return {
    id: str(r, "id", what),
    head_sha: str(r, "head_sha", what),
    grade_run_id: numOrNull(r, "grade_run_id", what),
    grade_run_attempt: numOrNull(r, "grade_run_attempt", what),
    status: oneOf(r, "status", STATUSES, what),
    verdict: oneOf(r, "verdict", VERDICTS, what),
    block_reason: r.block_reason === null || r.block_reason === undefined ? null : oneOf(r, "block_reason", BLOCKS, what),
    ai_outcome: r.ai_outcome === null || r.ai_outcome === undefined ? null : oneOf(r, "ai_outcome", OUTCOMES, what),
    comment: strOrNull(r, "comment", what),
    rubric_scores: typeof scores === "object" && scores !== null && !Array.isArray(scores) ? (scores as Record<string, unknown>) : {},
    github_review_id: numOrNull(r, "github_review_id", what),
    close_reason: r.close_reason === null || r.close_reason === undefined ? null : oneOf(r, "close_reason", CLOSES, what),
    updated_at: str(r, "updated_at", what),
    reused_from: strOrNull(r, "reused_from", what),
  }
}

/** A full row (all columns of ReviewRow), checked like the view row. */
export function toRow(raw: unknown, what: string): ReviewRow {
  const r = asRaw(raw, what)
  const attempts = numOrNull(r, "attempts", what)
  return {
    ...toViewRow(raw, what),
    user_id: str(r, "user_id", what),
    ticket_run_id: str(r, "ticket_run_id", what),
    diff_hash: strOrNull(r, "diff_hash", what),
    ai_call_id: strOrNull(r, "ai_call_id", what),
    attempts: attempts ?? bad(what, "attempts"),
    lease_until: strOrNull(r, "lease_until", what),
    lease_token: strOrNull(r, "lease_token", what),
    created_at: str(r, "created_at", what),
  }
}
