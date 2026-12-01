import { afterEach, describe, expect, it, vi } from "vitest"
import { recordBlockSafe } from "@/lib/tickets/record-block"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { TestsResult } from "@/lib/tickets/types"

type Call = { table: string; row: unknown; options: unknown }

/** A stub of the admin client: `ticket_blocks` accepts `upsert` only (an `insert` would be a bug here); a known row is ignored, as ON CONFLICT DO NOTHING does. */
const stubDb = () => {
  const calls: Call[] = []
  const seen = new Set<string>()
  const db = {
    from: (table: string) => ({
      upsert: async (row: { ticket_run_id: string; head_sha: string; reason: string }, options: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        calls.push({ table, row, options })
        const key = `${row.ticket_run_id}|${row.head_sha}|${row.reason}`
        if (seen.has(key) && options.ignoreDuplicates !== true) return { error: { code: "23505", message: "duplicate key" } }
        seen.add(key)
        return { error: null }
      },
    }),
  }
  return { db: db as unknown as Parameters<typeof createSupabaseTicketStore>[0], calls }
}

const result = { block_reason: "secret_in_code", pr_number: 5, head_sha: "h1", block_detail: { paths: ["a.pem"], count: 1, limit: null } } as unknown as TestsResult

describe("recordBlock is silent on a repeat", () => {
  afterEach(() => vi.restoreAllMocks())

  it("upserts with ON CONFLICT DO NOTHING on the unique key; a repeat gives no error and no log", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { db, calls } = stubDb()
    const store = createSupabaseTicketStore(db)
    await recordBlockSafe(store, { id: "r1" }, "u1", result)
    await recordBlockSafe(store, { id: "r1" }, "u1", result)
    expect(calls).toHaveLength(2)
    for (const c of calls) {
      expect(c.table).toBe("ticket_blocks")
      expect(c.options).toEqual({ onConflict: "ticket_run_id,head_sha,reason", ignoreDuplicates: true })
    }
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it("a real database error is still reported (code only)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const db = { from: () => ({ upsert: async () => ({ error: { code: "42501", message: "denied" } }) }) } as unknown as Parameters<typeof createSupabaseTicketStore>[0]
    await recordBlockSafe(createSupabaseTicketStore(db), { id: "r1" }, "u1", result)
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0][0])).not.toContain("denied")
  })
})
