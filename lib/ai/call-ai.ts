import "server-only"
import {
  BUDGET_WARN_RATIO,
  CALL_TIMEOUT_MS,
  BYTES_PER_TOKEN_ESTIMATE,
  GLOBAL_MONTHLY_BUDGET_USD,
  MAX_INPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
  PURPOSE_MODELS,
  STALE_RESERVATION_MINUTES,
  TICKET_LIMITS,
  USER_MONTHLY_BUDGET_USD,
  type AiPurpose,
} from "./config"
import { selectAiClient } from "./client"
import { computeCostUsd, estimateCostUsd, type ModelId } from "./pricing"
import { createSupabaseAiStore, type AiStore } from "./store"
import { AiClientError, type AiClient, type AiMessage, type AiResponse } from "./types"
import { errorCode } from "@/lib/tickets/errors"

export interface CallAiParams {
  purpose: AiPurpose
  userId: string
  sprintRunId: string | null
  ticketRunId: string
  cacheablePrefix: string
  system: string
  messages: AiMessage[]
  /** RL-09 hook: a reason to skip the call (deterministic block_reason, unchanged diff). No reservation, no request. */
  skipReason?: string
}

export type CallAiResult =
  /** `provider` is "stub" when AI is not configured: that text is not a real review or answer. */
  | { kind: "ok"; text: string; callId: string; provider: string }
  | { kind: "limit"; reason: "review_limit" | "chat_limit" }
  | { kind: "budget"; scope: "global" | "user" }
  | { kind: "disabled" }
  | { kind: "skipped"; reason: string }
  | { kind: "too_large" }
  /**
   * `callId` is set only when the provider answered with a usage (a paid answer) that is unusable (cut, refused, empty, a stop other than end_turn):
   * the caller can remember it and not pay again for the same input. A timeout or a broken connection (no answer, no usage) has no `callId`:
   * the journal may count it at the reservation estimate (money), but for the caller nothing was delivered and the call may be repeated.
   */
  | { kind: "error"; code: string; callId?: string }

export interface AiDeps {
  client: AiClient
  store: AiStore
  log: { warn(line: string): void; error(line: string): void }
  /** Milliseconds, for latency. */
  now: () => number
}

const defaultDeps = (): AiDeps => ({ client: selectAiClient(), store: createSupabaseAiStore(), log: console, now: Date.now })

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8")

/** Input tokens of a request by UTF-8 bytes (not characters: a Cyrillic character is 2 bytes and costs more than an ASCII one). Used for the cap and the reservation. */
export const estimateInputTokens = (p: Pick<CallAiParams, "cacheablePrefix" | "system" | "messages">): number => {
  const bytes = utf8Bytes(p.cacheablePrefix) + utf8Bytes(p.system) + p.messages.reduce((n, m) => n + utf8Bytes(m.content), 0)
  return Math.ceil(bytes / BYTES_PER_TOKEN_ESTIMATE)
}

/** Error code safe to log: a fixed label, never provider or driver text. */
const codeOf = (e: unknown): string => (e instanceof AiClientError ? e.code : errorCode(e).code)

/** The SDK's own timeout (timeoutMs) fires first; this outer deadline is a safeguard for clients that ignore it, and aborts the request. */
const OUTER_TIMEOUT_GRACE_MS = 2000

function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new AiClientError("timeout"))
    }, ms + OUTER_TIMEOUT_GRACE_MS)
  })
  return Promise.race([work(controller.signal), timeout]).finally(() => clearTimeout(timer))
}

/** `end_turn` with some text is the only complete answer. Anything else is an error code (the usage is still billed and journaled). */
function incompleteCode(res: AiResponse): string | null {
  if (res.stopReason !== "end_turn") {
    const why = res.stopReason === "model_context_window_exceeded" ? "context_exceeded" : res.stopReason
    return why === "max_tokens" || why === "refusal" || why === "context_exceeded" ? why : `stop_${String(why).replace(/[^a-z_]/g, "")}`
  }
  return res.text.trim() === "" ? "empty" : null
}

/** Logs once if this call took the month's global spend across the warning threshold. Numbers only. */
function warnIfThreshold(deps: AiDeps, before: number, costUsd: number): void {
  const threshold = GLOBAL_MONTHLY_BUDGET_USD * BUDGET_WARN_RATIO
  if (before < threshold && before + costUsd >= threshold) {
    deps.log.warn(
      `[ai] budget warning spend_usd=${(before + costUsd).toFixed(4)} limit_usd=${GLOBAL_MONTHLY_BUDGET_USD} threshold=${BUDGET_WARN_RATIO}`,
    )
  }
}

/** A held reservation: its id, the month's spend before it, the purpose and the estimate that was sent to reserve_ai_call (0 for the stub). */
type Reserved = { id: string; before: number; purpose: AiPurpose; estimatedCostUsd: number }

/**
 * Error codes of a review that is journaled at the reservation estimate when there is no usage: the request went out but no answer came back
 * (our deadline or the SDK timeout, a broken connection). The provider may have processed and billed it even though the response never reached us.
 * An explicit provider answer with an error (http_<status>, 4xx, 529), provider_error, unknown and anything else are not billed: cost 0.
 */
const BILLABLE_WITHOUT_RESPONSE_CODES: readonly string[] = ["timeout", "connection"]

/**
 * What a settled call costs. With usage: computed from it (the stub is free, its usage is fictional). Without usage: a review is journaled at
 * the estimate of its reservation only when the code is in BILLABLE_WITHOUT_RESPONSE_CODES (request sent, no answer), so such a failure counts
 * toward the per-ticket limit of 5 (reserve_ai_call counts error rows with cost_usd > 0) and the budgets. Any other failure, chat and the stub: 0.
 */
function costOf(deps: AiDeps, reserved: Reserved, model: ModelId, usage: AiResponse["usage"] | null, code: string | null): number {
  if (deps.client.provider === "stub") return 0
  if (usage) return computeCostUsd(model, usage)
  if (reserved.purpose !== "review" || code === null) return 0
  return BILLABLE_WITHOUT_RESPONSE_CODES.includes(code) ? reserved.estimatedCostUsd : 0
}

async function settle(
  deps: AiDeps,
  reserved: Reserved,
  model: ModelId,
  startedAt: number,
  outcome: { ok: true; res: AiResponse } | { ok: false; code: string; res?: AiResponse },
): Promise<void> {
  const latencyMs = Math.max(0, Math.round(deps.now() - startedAt))
  const usage = outcome.res?.usage ?? null
  const costUsd = costOf(deps, reserved, model, usage, outcome.ok ? null : outcome.code)
  await deps.store.finish({
    id: reserved.id,
    status: outcome.ok ? "ok" : "error",
    inputTokens: usage?.input ?? null,
    cacheReadTokens: usage?.cacheRead ?? null,
    cacheWriteTokens: usage?.cacheWrite ?? null,
    outputTokens: usage?.output ?? null,
    costUsd,
    latencyMs,
    errorCode: outcome.ok ? null : outcome.code,
  })
  warnIfThreshold(deps, reserved.before, costUsd)
}

async function reserveOrDeny(p: CallAiParams, model: ModelId, deps: AiDeps): Promise<CallAiResult | Reserved> {
  if (p.purpose !== "review" && p.purpose !== "chat") return { kind: "disabled" }
  const estimatedCostUsd = deps.client.provider === "stub" ? 0 : estimateCostUsd(model, estimateInputTokens(p), MAX_OUTPUT_TOKENS[p.purpose])
  const r = await deps.store.reserve({
    userId: p.userId,
    sprintRunId: p.sprintRunId,
    ticketRunId: p.ticketRunId,
    purpose: p.purpose,
    provider: deps.client.provider,
    model,
    // The stub is free; the per-ticket limit still applies to it.
    estimatedCostUsd,
    globalBudgetUsd: GLOBAL_MONTHLY_BUDGET_USD,
    userBudgetUsd: USER_MONTHLY_BUDGET_USD,
    ticketLimit: TICKET_LIMITS[p.purpose],
    staleMinutes: STALE_RESERVATION_MINUTES,
  })
  if (r.status === "user_gone") {
    console.info("[ai] user gone, skipped")
    return { kind: "skipped", reason: "user_gone" }
  }
  if (r.status === "reserved") return { id: r.id, before: r.monthSpendUsd, purpose: p.purpose, estimatedCostUsd }
  if (r.reason === "ticket_limit") return { kind: "limit", reason: p.purpose === "review" ? "review_limit" : "chat_limit" }
  return { kind: "budget", scope: r.reason === "user_budget" ? "user" : "global" }
}

async function run(p: CallAiParams, model: ModelId, deps: AiDeps): Promise<CallAiResult> {
  const reserved = await reserveOrDeny(p, model, deps)
  if (!("id" in reserved)) return reserved
  const startedAt = deps.now()
  const timeoutMs = CALL_TIMEOUT_MS[p.purpose]
  try {
    const res = await withTimeout(
      (signal) =>
        deps.client.complete({
          model,
          cacheablePrefix: p.cacheablePrefix,
          system: p.system,
          messages: p.messages,
          maxOutputTokens: MAX_OUTPUT_TOKENS[p.purpose],
          timeoutMs,
          signal,
        }),
      timeoutMs,
    )
    const incomplete = incompleteCode(res)
    if (incomplete !== null) {
      await settleLogged(deps, reserved, model, startedAt, { ok: false, code: incomplete, res })
      return errorResult(deps, reserved, model, incomplete, res.usage)
    }
    await settleLogged(deps, reserved, model, startedAt, { ok: true, res })
    return { kind: "ok", text: res.text, callId: reserved.id, provider: deps.client.provider }
  } catch (e) {
    const code = codeOf(e)
    await settleLogged(deps, reserved, model, startedAt, { ok: false, code })
    return errorResult(deps, reserved, model, code, null)
  }
}

/**
 * An error of a reserved call: with the call id only when the provider answered with a usage and the journal counts it as paid (cost above 0,
 * the same rule as `settle`). Without usage (timeout, connection, any failure before an answer) there is no call id, whatever the journal says.
 */
function errorResult(deps: AiDeps, reserved: Reserved, model: ModelId, code: string, usage: AiResponse["usage"] | null): CallAiResult {
  return usage !== null && costOf(deps, reserved, model, usage, code) > 0 ? { kind: "error", code, callId: reserved.id } : { kind: "error", code }
}

/** A failed journal write must not turn a delivered answer into an error or throw; the reservation keeps counting toward the budget at its estimate (no expiry); age only frees the per-ticket count. */
async function settleLogged(
  deps: AiDeps,
  reserved: Reserved,
  model: ModelId,
  startedAt: number,
  outcome: Parameters<typeof settle>[4],
): Promise<void> {
  try {
    await settle(deps, reserved, model, startedAt, outcome)
  } catch (e) {
    deps.log.error(`[ai] finish_ai_call failed code=${codeOf(e)}`)
  }
}

/** Never throws. Order: disabled, skipped, input size, reservation (limits and budget), request, journal. */
export async function callAi(params: CallAiParams, deps?: AiDeps): Promise<CallAiResult> {
  const model = PURPOSE_MODELS[params.purpose]
  if (model === null) return { kind: "disabled" }
  if (params.skipReason !== undefined) return { kind: "skipped", reason: params.skipReason }
  if (estimateInputTokens(params) > MAX_INPUT_TOKENS[model]) return { kind: "too_large" }
  let resolved: AiDeps | undefined
  try {
    resolved = deps ?? defaultDeps()
    return await run(params, model, resolved)
  } catch (e) {
    // Reached when deps could not be built or the reservation failed: nothing was sent to the provider.
    ;(resolved?.log ?? console).error(`[ai] call failed code=${codeOf(e)}`)
    return { kind: "error", code: codeOf(e) }
  }
}
