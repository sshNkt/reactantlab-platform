import { describe, expect, it } from "vitest"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { ApplyTestRunInput, TestsResult } from "@/lib/tickets/types"

type Row = Record<string, unknown>

/**
 * Fake of the Supabase client for ticket_runs: select by id, and update with eq / is / in filters evaluated against the
 * row at the moment of the update (like one SQL statement). `afterSelect` runs once after the first select, to model a
 * concurrent writer between the read and the update.
 */
function fakeDb(row: Row, afterSelect: () => void) {
  let selects = 0
  const from = () => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    const b = {
      select: () => b,
      update: (p: Row) => ((patch = p), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      is: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
      maybeSingle: async () => {
        const data = { ...row }
        if (++selects === 1) afterSelect()
        return { data, error: null }
      },
      then: (resolve: (v: unknown) => unknown) => {
        const hit = filters.every((f) => f(row))
        if (patch && hit) Object.assign(row, patch)
        return Promise.resolve({ data: hit ? [{ id: row.id }] : [], error: null }).then(resolve)
      },
    }
    return b
  }
  return { from } as never
}

const result = { version: 1, status: "error", error_kind: null, block_reason: "tests_or_ci_modified", passed: 0, total: 0, head_sha: "h1", ticket: "SLOT-102", run: { id: 5, attempt: 1, url: null, completed_at: "x" }, criteria: [] } as TestsResult
const input = (runId: number, extra: Partial<ApplyTestRunInput> = {}): ApplyTestRunInput => ({ headSha: "h1", runId, attempt: 1, result, nextStatus: "in_progress", countAttempt: false, ...extra })
const base = (): Row => ({ id: "r1", attempts: 1, head_sha: "h1", status: "in_progress", last_run_id: 3, last_run_attempt: 1 })

describe("applyTestRun compare-and-set", () => {
  it("applies a blocked run without changing attempts", async () => {
    const row = base()
    const store = createSupabaseTicketStore(fakeDb(row, () => undefined))
    expect(await store.applyTestRun("r1", input(5))).toBe("applied")
    expect(row).toMatchObject({ attempts: 1, last_run_id: 5, last_run_attempt: 1 })
  })

  it("an older blocked run does not roll last_run_id back when a newer run was counted between the read and the update", async () => {
    const row = base()
    // run 7 (newer) is counted by someone else after our read of last_run_id = 3; a blocked run does not touch attempts
    const store = createSupabaseTicketStore(fakeDb(row, () => Object.assign(row, { last_run_id: 7, last_run_attempt: 1 })))
    // the retry reads last_run_id = 7 and sees run 5 as already counted
    expect(await store.applyTestRun("r1", input(5))).toBe("duplicate")
    expect(row).toMatchObject({ last_run_id: 7, attempts: 1 })
  })

  it("a first run (last_run_* null) applies, and loses to a concurrent first run", async () => {
    const row = { ...base(), last_run_id: null, last_run_attempt: null }
    const alone = createSupabaseTicketStore(fakeDb({ ...row }, () => undefined))
    expect(await alone.applyTestRun("r1", input(5))).toBe("applied")
    const raced = { ...row }
    const store = createSupabaseTicketStore(fakeDb(raced, () => Object.assign(raced, { last_run_id: 9, last_run_attempt: 1 })))
    expect(await store.applyTestRun("r1", input(5))).toBe("duplicate")
    expect(raced.last_run_id).toBe(9)
  })
})
