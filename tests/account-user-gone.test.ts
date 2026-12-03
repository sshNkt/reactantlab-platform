import { afterEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { isUserGone, looksLikeUserGone, userGoneQuietly } from "@/lib/account/user-gone"
import { DbError } from "@/lib/tickets/errors"
import { createSupabaseAiStore } from "@/lib/ai/store"
import { callAi, type AiDeps } from "@/lib/ai/call-ai"
import type { AiStore } from "@/lib/ai/store"

const dbWith = (data: unknown, error: unknown = null) =>
  ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error }) }) }) }) }) as unknown as Pick<SupabaseClient, "from">

afterEach(() => vi.restoreAllMocks())

describe("isUserGone", () => {
  it("true without a row or with the mark; false for a live user; false when the read fails", async () => {
    expect(await isUserGone(dbWith(null), "u")).toBe(true)
    expect(await isUserGone(dbWith({ id: "u", deletion_started_at: "2026-12-03T10:00:00Z" }), "u")).toBe(true)
    expect(await isUserGone(dbWith({ id: "u", deletion_started_at: null }), "u")).toBe(false)
    expect(await isUserGone(dbWith(null, { code: "XX000" }), "u")).toBe(false)
  })
})

describe("userGoneQuietly", () => {
  const fk = new DbError("review upsert", "x", "23503")
  it("a foreign key error of a gone user is skipped with one info line and no error", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
    expect(await userGoneQuietly(fk, "u", "review", async () => true)).toBe(true)
    expect(info).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()
  })
  it("23503 of a LIVE user (an unknown persona) stays an error: not swallowed", async () => {
    expect(await userGoneQuietly(fk, "u", "memory", async () => false)).toBe(false)
  })
  it("other errors are never looked into", async () => {
    const check = vi.fn(async () => true)
    expect(await userGoneQuietly(new Error("x"), "u", "w", check)).toBe(false)
    expect(await userGoneQuietly(new DbError("x", "y", "42P01"), "u", "w", check)).toBe(false)
    expect(check).not.toHaveBeenCalled()
    expect(looksLikeUserGone(new DbError("x", "y", "PGRST116"))).toBe(true)
  })
})

describe("AI reservation of a deleted user", () => {
  const input = { userId: "u", sprintRunId: null, ticketRunId: "t", purpose: "chat" as const, provider: "stub", model: "m", estimatedCostUsd: 0, globalBudgetUsd: 1, userBudgetUsd: 1, ticketLimit: 1, staleMinutes: 1 }
  const rpcDb = (rpcError: { code: string; message: string }, userRow: unknown) =>
    ({
      rpc: async () => ({ data: null, error: rpcError }),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: userRow, error: null }) }) }) }),
    }) as never

  it("the store answers user_gone for 23503 when the user is gone, and throws for a live user", async () => {
    const gone = createSupabaseAiStore(rpcDb({ code: "23503", message: "fk" }, null))
    expect(await gone.reserve(input)).toEqual({ status: "user_gone" })
    const live = createSupabaseAiStore(rpcDb({ code: "23503", message: "fk" }, { id: "u", deletion_started_at: null }))
    await expect(live.reserve(input)).rejects.toBeInstanceOf(DbError)
  })

  it("callAi turns user_gone into skipped without console.error and without limit or budget", async () => {
    const store: AiStore = { reserve: async () => ({ status: "user_gone" }), finish: async () => undefined, monthSpend: async () => 0 }
    const log = { warn: vi.fn(), error: vi.fn() }
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const deps: AiDeps = { client: { provider: "stub", complete: vi.fn() }, store, log, now: () => 0 }
    const r = await callAi({ purpose: "chat", userId: "u", sprintRunId: null, ticketRunId: "t", cacheablePrefix: "p", system: "s", messages: [{ role: "user", content: "hi" }] }, deps)
    expect(r).toEqual({ kind: "skipped", reason: "user_gone" })
    expect(deps.client.complete).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalled()
  })
})
