import { describe, expect, it, vi } from "vitest"
import { callAi, estimateInputTokens, type AiDeps, type CallAiParams } from "@/lib/ai/call-ai"
import { BYTES_PER_TOKEN_ESTIMATE } from "@/lib/ai/config"
import { reviewAction } from "@/lib/ai/review-outcome"
import { DbError } from "@/lib/tickets/errors"
import type { AiStore, FinishInput, ReserveInput, ReserveResult } from "@/lib/ai/store"
import { AiClientError, type AiClient, type AiRequest } from "@/lib/ai/types"

const KEY = "sk-ant-secret-key"

const params = (over: Partial<CallAiParams> = {}): CallAiParams => ({
  purpose: "review",
  userId: "u1",
  sprintRunId: "s1",
  ticketRunId: "t1",
  cacheablePrefix: "prefix",
  system: "system",
  messages: [{ role: "user", content: "diff" }],
  ...over,
})

function setup(opts: { reserve?: ReserveResult | Error; client?: Partial<AiClient>; provider?: string } = {}) {
  const reserves: ReserveInput[] = []
  const finishes: FinishInput[] = []
  const requests: AiRequest[] = []
  const store: AiStore = {
    async reserve(i) {
      reserves.push(i)
      if (opts.reserve instanceof Error) throw opts.reserve
      return opts.reserve ?? { status: "reserved", id: "c1", monthSpendUsd: 1 }
    },
    async finish(i) {
      finishes.push(i)
    },
    async monthSpend() {
      return 0
    },
  }
  const client: AiClient = {
    provider: opts.provider ?? "anthropic",
    async complete(req) {
      requests.push(req)
      return { text: "hello", usage: { input: 1000, cacheRead: 2000, cacheWrite: 0, output: 500 }, stopReason: "end_turn" }
    },
    ...opts.client,
  }
  const log = { warn: vi.fn(), error: vi.fn() }
  let t = 0
  const deps: AiDeps = { client, store, log, now: () => (t += 100) }
  return { deps, reserves, finishes, requests, log }
}

describe("callAi ok path", () => {
  it("reserves, calls, and finishes with the actual usage and cost", async () => {
    const s = setup()
    const r = await callAi(params(), s.deps)
    expect(r).toEqual({ kind: "ok", text: "hello", callId: "c1", provider: "anthropic" })
    expect(s.reserves[0]).toMatchObject({ purpose: "review", model: "claude-sonnet-5-5", ticketLimit: 5, userId: "u1" })
    expect(s.requests[0]).toMatchObject({ model: "claude-sonnet-5-5", cacheablePrefix: "prefix" })
    expect(s.finishes[0]).toMatchObject({ id: "c1", status: "ok", inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 500, latencyMs: 100, errorCode: null })
    expect(s.finishes[0].costUsd).toBeCloseTo((1000 * 2 + 2000 * 0.1 + 500 * 10) / 1e6, 9)
  })
  it("uses Haiku and the chat limit for chat", async () => {
    const s = setup()
    await callAi(params({ purpose: "chat" }), s.deps)
    expect(s.reserves[0]).toMatchObject({ model: "claude-haiku-5-5", ticketLimit: 15 })
  })
  it("records a zero cost for the stub", async () => {
    const s = setup({ provider: "stub" })
    await callAi(params(), s.deps)
    expect(s.finishes[0].costUsd).toBe(0)
    expect(s.reserves[0].provider).toBe("stub")
  })
})

describe("callAi refusals without a request", () => {
  it.each([
    ["review", "ticket_limit", { kind: "limit", reason: "review_limit" }],
    ["chat", "ticket_limit", { kind: "limit", reason: "chat_limit" }],
    ["review", "global_budget", { kind: "budget", scope: "global" }],
    ["chat", "user_budget", { kind: "budget", scope: "user" }],
  ] as const)("%s denied by %s", async (purpose, reason, expected) => {
    const s = setup({ reserve: { status: "denied", reason, monthSpendUsd: 10 } })
    expect(await callAi(params({ purpose }), s.deps)).toEqual(expected)
    expect(s.requests).toHaveLength(0)
    expect(s.finishes).toHaveLength(0)
  })
  it.each(["standup", "memory", "retro"] as const)("%s is disabled", async (purpose) => {
    const s = setup()
    expect(await callAi(params({ purpose }), s.deps)).toEqual({ kind: "disabled" })
    expect(s.reserves).toHaveLength(0)
  })
  it("skips with the given reason, no reservation", async () => {
    const s = setup()
    expect(await callAi(params({ skipReason: "tests_failed" }), s.deps)).toEqual({ kind: "skipped", reason: "tests_failed" })
    expect(s.reserves).toHaveLength(0)
    expect(s.requests).toHaveLength(0)
  })
  describe("input estimate by UTF-8 bytes", () => {
    const req = (content: string, over: Partial<CallAiParams> = {}) => ({ cacheablePrefix: "", system: "", messages: [{ role: "user" as const, content }], ...over })
    it("ASCII: one byte per character", () => {
      expect(estimateInputTokens(req("x".repeat(1000)))).toBe(1000 / BYTES_PER_TOKEN_ESTIMATE)
      expect(estimateInputTokens(req("x", { cacheablePrefix: "ab", system: "cd" }))).toBe(Math.ceil(5 / BYTES_PER_TOKEN_ESTIMATE))
    })
    it("Cyrillic: two bytes per character, so twice the ASCII estimate for the same length", () => {
      expect(estimateInputTokens(req("ж".repeat(1000)))).toBe(2 * estimateInputTokens(req("x".repeat(1000))))
    })
    it("never below the real input: the worst real ratio seen is 1/2.4 tokens per ASCII byte (11-25% above chars / 3)", () => {
      expect(estimateInputTokens(req("x".repeat(24_000)))).toBeGreaterThanOrEqual((24_000 / 3) * 1.25)
    })
    it("the cap of Haiku uses bytes: 89k Cyrillic characters pass, 91k are too large; ASCII passes up to twice as many", async () => {
      const chat = (content: string) => params({ purpose: "chat", messages: [{ role: "user", content }] })
      const small = setup()
      expect(await callAi(chat("ж".repeat(91_000)), small.deps)).toEqual({ kind: "too_large" })
      expect(small.reserves).toHaveLength(0)
      const ok = setup()
      expect((await callAi(chat("ж".repeat(89_000)), ok.deps)).kind).not.toBe("too_large")
      expect((await callAi(chat("x".repeat(89_000 * 2)), setup().deps)).kind).not.toBe("too_large")
    })
  })
  it("refuses a Haiku input above the cap before reserving", async () => {
    const s = setup()
    const big = "x".repeat(90_000 * BYTES_PER_TOKEN_ESTIMATE + BYTES_PER_TOKEN_ESTIMATE)
    expect(await callAi(params({ purpose: "chat", messages: [{ role: "user", content: big }] }), s.deps)).toEqual({ kind: "too_large" })
    expect(s.reserves).toHaveLength(0)
  })
})

describe("callAi failures never throw", () => {
  it("client error: finish with status error and the code", async () => {
    const s = setup({ client: { complete: async () => { throw new AiClientError("http_529") } } })
    expect(await callAi(params(), s.deps)).toEqual({ kind: "error", code: "http_529" })
    expect(s.finishes[0]).toMatchObject({ status: "error", errorCode: "http_529", inputTokens: null })
  })
  it("review: a connection failure without usage is journaled at the estimate (counts toward the limit and the budgets), but has no call id", async () => {
    const s = setup({ client: { complete: async () => { throw new AiClientError("connection") } } })
    expect(await callAi(params(), s.deps)).toEqual({ kind: "error", code: "connection" })
    expect(s.reserves[0].estimatedCostUsd).toBeGreaterThan(0)
    expect(s.finishes[0]).toMatchObject({ errorCode: "connection", costUsd: s.reserves[0].estimatedCostUsd })
  })
  it("review: an explicit provider error (http_529) is journaled at 0", async () => {
    const s = setup({ client: { complete: async () => { throw new AiClientError("http_529") } } })
    // Not billed: no call id.
    expect(await callAi(params(), s.deps)).toEqual({ kind: "error", code: "http_529" })
    expect(s.reserves[0].estimatedCostUsd).toBeGreaterThan(0)
    expect(s.finishes[0]).toMatchObject({ errorCode: "http_529", costUsd: 0 })
  })
  it("review: http_401 is journaled at 0", async () => {
    const s = setup({ client: { complete: async () => { throw new AiClientError("http_401") } } })
    await callAi(params(), s.deps)
    expect(s.finishes[0]).toMatchObject({ errorCode: "http_401", costUsd: 0 })
  })
  it("review: a timeout is journaled at the estimate, but has no call id (nothing was delivered)", async () => {
    vi.useFakeTimers()
    try {
      const s = setup({ client: { complete: () => new Promise(() => {}) } })
      const p = callAi(params(), s.deps)
      await vi.advanceTimersByTimeAsync(300_000)
      expect(await p).toEqual({ kind: "error", code: "timeout" })
      expect(s.finishes[0]).toMatchObject({ status: "error", errorCode: "timeout", costUsd: s.reserves[0].estimatedCostUsd })
      expect(s.finishes[0].costUsd).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })
  it("chat: a failure without usage stays 0", async () => {
    const s = setup({ client: { complete: async () => { throw new AiClientError("timeout") } } })
    await callAi(params({ purpose: "chat" }), s.deps)
    expect(s.finishes[0]).toMatchObject({ status: "error", costUsd: 0 })
  })
  it("stub: a failure without usage stays 0", async () => {
    const s = setup({ provider: "stub", client: { complete: async () => { throw new AiClientError("timeout") } } })
    await callAi(params(), s.deps)
    expect(s.reserves[0].estimatedCostUsd).toBe(0)
    expect(s.finishes[0].costUsd).toBe(0)
  })
  it("timeout: error with code timeout", async () => {
    vi.useFakeTimers()
    try {
      const s = setup({ client: { complete: () => new Promise(() => {}) } })
      const p = callAi(params({ purpose: "chat" }), s.deps)
      await vi.advanceTimersByTimeAsync(33_000)
      expect(await p).toEqual({ kind: "error", code: "timeout" })
      expect(s.finishes[0]).toMatchObject({ status: "error", errorCode: "timeout" })
    } finally {
      vi.useRealTimers()
    }
  })
  it("unknown client error is labelled without its text", async () => {
    const s = setup({ client: { complete: async () => { throw new Error(`boom ${KEY}`) } } })
    const r = await callAi(params(), s.deps)
    expect(r).toEqual({ kind: "error", code: "unknown" })
    expect(JSON.stringify(s.finishes)).not.toContain(KEY)
  })
  it("store failure on reserve: error, no request, no driver text in the log", async () => {
    const s = setup({ reserve: new DbError("reserve_ai_call", "password authentication failed") })
    expect(await callAi(params(), s.deps)).toEqual({ kind: "error", code: "db_error" })
    expect(s.requests).toHaveLength(0)
    expect(s.log.error.mock.calls.flat().join(" ")).not.toContain("password")
    expect(s.log.error).toHaveBeenCalledWith("[ai] call failed code=db_error")
  })
  it("store failure on finish: the delivered answer is kept, logged by code only", async () => {
    const s = setup()
    s.deps.store.finish = async () => { throw new DbError("finish_ai_call", "secret driver text") }
    expect(await callAi(params(), s.deps)).toMatchObject({ kind: "ok" })
    expect(s.log.error).toHaveBeenCalledWith("[ai] finish_ai_call failed code=db_error")
  })
})

describe("incomplete answers", () => {
  const answer = (text: string, stopReason: string | null) => ({
    complete: async () => ({ text, usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 4000 }, stopReason }),
  })
  it.each([
    ["max_tokens", "partial", "max_tokens"],
    ["refusal", "", "refusal"],
    ["model_context_window_exceeded", "x", "context_exceeded"],
    ["tool_use", "x", "stop_tool_use"],
    ["end_turn", "  ", "empty"],
  ])("stop %s gives error %s and the journal keeps usage and cost", async (stop, text, code) => {
    const s = setup({ client: answer(text, stop) })
    // The answer was billed (usage): the call id comes back, so the caller does not pay again for the same input.
    expect(await callAi(params(), s.deps)).toEqual({ kind: "error", code, callId: "c1" })
    expect(s.finishes[0]).toMatchObject({ status: "error", errorCode: code, inputTokens: 1000, outputTokens: 4000 })
    expect(s.finishes[0].costUsd).toBeCloseTo((1000 * 2 + 4000 * 10) / 1e6, 9)
  })
})

describe("stub", () => {
  it("is marked, costs nothing to reserve, and is never Ana's review", async () => {
    const s = setup({ provider: "stub" })
    const r = await callAi(params(), s.deps)
    expect(r).toMatchObject({ kind: "ok", provider: "stub" })
    expect(s.reserves[0].estimatedCostUsd).toBe(0)
    expect(s.reserves[0].ticketLimit).toBe(5)
    expect(reviewAction(r)).toEqual({ action: "approve_on_green_tests" })
  })
})

describe("outer timeout", () => {
  it("fires after the SDK timeout plus grace and aborts the request", async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      const s = setup({ client: { complete: (req) => { signal = req.signal; return new Promise(() => {}) } } })
      const p = callAi(params({ purpose: "chat" }), s.deps)
      await vi.advanceTimersByTimeAsync(31_000)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(signal?.aborted).toBe(true)
      expect(await p).toEqual({ kind: "error", code: "timeout" })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("80% warning", () => {
  it("logs once when the call crosses the threshold, numbers only", async () => {
    const s = setup({ reserve: { status: "reserved", id: "c1", monthSpendUsd: 39.999 } })
    await callAi(params(), s.deps)
    expect(s.log.warn).toHaveBeenCalledTimes(1)
    const line = String(s.log.warn.mock.calls[0][0])
    expect(line).toMatch(/spend_usd=40\.\d+ limit_usd=50 threshold=0\.8/)
    expect(line).not.toContain(KEY)
  })
  it("stays quiet below the threshold and when already above it", async () => {
    const low = setup({ reserve: { status: "reserved", id: "c1", monthSpendUsd: 5 } })
    await callAi(params(), low.deps)
    const high = setup({ reserve: { status: "reserved", id: "c1", monthSpendUsd: 45 } })
    await callAi(params(), high.deps)
    expect(low.log.warn).not.toHaveBeenCalled()
    expect(high.log.warn).not.toHaveBeenCalled()
  })
})

describe("reviewAction", () => {
  it("comments on ok, templates on skipped, approves on green tests otherwise", () => {
    expect(reviewAction({ kind: "ok", text: "t", callId: "c", provider: "anthropic" })).toEqual({ action: "ana_comment", text: "t" })
    expect(reviewAction({ kind: "skipped", reason: "tests_failed" })).toEqual({ action: "use_template", reason: "tests_failed" })
    for (const r of [
      { kind: "limit", reason: "review_limit" },
      { kind: "budget", scope: "global" },
      { kind: "error", code: "timeout" },
      { kind: "disabled" },
      { kind: "too_large" },
    ] as const) {
      expect(reviewAction(r)).toEqual({ action: "approve_on_green_tests" })
    }
  })
})
