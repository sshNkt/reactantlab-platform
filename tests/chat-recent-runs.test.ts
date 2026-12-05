import { describe, expect, it, vi } from "vitest"
import { createSupabaseChatStore } from "@/lib/chat/store"

vi.mock("server-only", () => ({}))

/** A query builder that records the calls and answers with `rows` at the end of the chain. */
function fakeDb(rows: unknown[]) {
  const calls: Array<[string, unknown[]]> = []
  const q: Record<string, unknown> = {}
  for (const name of ["select", "eq", "in", "order"]) q[name] = (...args: unknown[]) => (calls.push([name, args]), q)
  q.limit = (...args: unknown[]) => (calls.push(["limit", args]), Promise.resolve({ data: rows, error: null }))
  return { db: { from: () => q } as never, calls }
}

describe("recentTestRuns", () => {
  it("reads only tests_result and tests_blocked, newest first; a blocked row comes back as blocked", async () => {
    const { db, calls } = fakeDb([
      { kind: "tests_result", params: { passed: 1, total: 3, status: "failed" } },
      { kind: "tests_blocked", params: { reason: "secret_in_code" } },
      { kind: "tests_result", params: { passed: 3, total: 3 } },
      { kind: "tests_result", params: { nonsense: true } },
    ])
    const runs = await createSupabaseChatStore(db).recentTestRuns("u1", "tr", 2)
    expect(calls).toContainEqual(["in", ["kind", ["tests_result", "tests_blocked"]]])
    expect(calls).toContainEqual(["limit", [2]])
    expect(runs).toEqual([
      { passed: 1, total: 3, status: "failed" },
      { passed: 0, total: 0, status: null, blocked: true },
      { passed: 3, total: 3, status: null },
    ])
  })
})
