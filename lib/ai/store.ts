import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import { isUserGone } from "@/lib/account/user-gone"
import type { AiPurpose } from "./config"

export interface ReserveInput {
  userId: string
  sprintRunId: string | null
  ticketRunId: string
  purpose: AiPurpose
  provider: string
  model: string
  estimatedCostUsd: number
  globalBudgetUsd: number
  userBudgetUsd: number
  ticketLimit: number
  staleMinutes: number
}

export type DenyReason = "ticket_limit" | "user_budget" | "global_budget"

export type ReserveResult =
  | { status: "reserved"; id: string; monthSpendUsd: number }
  | { status: "denied"; reason: DenyReason; monthSpendUsd: number }
  /** RL-16: the user was deleted (or is being deleted) before the reservation: nothing is reserved, nothing is an error. */
  | { status: "user_gone" }

export interface FinishInput {
  id: string
  status: "ok" | "error"
  inputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  outputTokens: number | null
  costUsd: number
  latencyMs: number
  errorCode: string | null
}

export interface AiStore {
  reserve(input: ReserveInput): Promise<ReserveResult>
  finish(input: FinishInput): Promise<void>
  /** Global spend of the current UTC month (for the 80% check and RL-20). */
  monthSpend(): Promise<number>
}

const DENY_REASONS: readonly string[] = ["ticket_limit", "user_budget", "global_budget"]

function parseReserve(data: unknown): ReserveResult {
  const r = data as { status?: unknown; id?: unknown; reason?: unknown; month_spend_usd?: unknown } | null
  const spend = Number(r?.month_spend_usd)
  if (!Number.isFinite(spend)) throw new DbError("reserve_ai_call", "unexpected result")
  if (r?.status === "reserved" && typeof r.id === "string") return { status: "reserved", id: r.id, monthSpendUsd: spend }
  if (r?.status === "denied" && typeof r.reason === "string" && DENY_REASONS.includes(r.reason)) {
    return { status: "denied", reason: r.reason as DenyReason, monthSpendUsd: spend }
  }
  throw new DbError("reserve_ai_call", "unexpected result")
}

export function createSupabaseAiStore(db = createAdminClient(), log: { error(line: string): void } = console): AiStore {
  return {
    async reserve(i) {
      const { data, error } = await db.rpc("reserve_ai_call", {
        p_user_id: i.userId,
        p_sprint_run_id: i.sprintRunId,
        p_ticket_run_id: i.ticketRunId,
        p_purpose: i.purpose,
        p_provider: i.provider,
        p_model: i.model,
        p_estimated_cost_usd: i.estimatedCostUsd,
        p_global_budget_usd: i.globalBudgetUsd,
        p_user_budget_usd: i.userBudgetUsd,
        p_ticket_limit: i.ticketLimit,
        p_stale_minutes: i.staleMinutes,
      })
      if (error) {
        // 23503: the user row the reservation points at is gone. Only if the user really is gone it is "user gone"; otherwise the error stays.
        if (error.code === "23503" && (await isUserGone(db, i.userId))) return { status: "user_gone" }
        throw new DbError("reserve_ai_call", error.message, error.code)
      }
      return parseReserve(data)
    },
    async finish(i) {
      const { data, error } = await db.rpc("finish_ai_call", {
        p_id: i.id,
        p_status: i.status,
        p_input_tokens: i.inputTokens,
        p_cache_read_tokens: i.cacheReadTokens,
        p_cache_write_tokens: i.cacheWriteTokens,
        p_output_tokens: i.outputTokens,
        p_cost_usd: i.costUsd,
        p_latency_ms: i.latencyMs,
        p_error_code: i.errorCode,
      })
      if (error) throw new DbError("finish_ai_call", error.message, error.code)
      // false: the row was not found or already finished. Not an exception; the log line carries only the code.
      if (data === false) log.error("[ai] finish_ai_call no_row")
    },
    async monthSpend() {
      const { data, error } = await db.rpc("ai_month_spend", { p_user_id: null })
      if (error) throw new DbError("ai_month_spend", error.message, error.code)
      const n = Number(data)
      if (!Number.isFinite(n)) throw new DbError("ai_month_spend", "unexpected result")
      return n
    },
  }
}
