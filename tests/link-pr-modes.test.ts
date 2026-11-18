import { describe, expect, it } from "vitest"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

type Row = Record<string, unknown>

/** Fake of the Supabase client for one ticket_runs row: eq / in / or (is, eq, lte) evaluated against the row at update time. */
function fakeDb(row: Row) {
  const from = () => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    const clause = (text: string) => {
      const [col, op, ...rest] = text.split(".")
      const raw = rest.join(".").replace(/^"|"$/g, "")
      return (r: Row) => (op === "is" ? r[col] === null : op === "eq" ? String(r[col]) === raw : op === "lte" ? r[col] !== null && Number(r[col]) <= Number(raw) : false)
    }
    const b = {
      update: (p: Row) => ((patch = p), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
      or: (text: string) => {
        const parts = text.split(",").map(clause)
        filters.push((r) => parts.some((f) => f(r)))
        return b
      },
      select: () => b,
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
const base = (pr: number | null): Row => ({ id: "r1", status: "in_progress", pr_number: pr, head_sha: "old" })

describe("linkPr modes (one statement, so parallel opened events cannot reorder PRs)", () => {
  it("newer: an older PR does not overwrite a newer one, in the statement itself", async () => {
    const row = base(6)
    expect(await createSupabaseTicketStore(fakeDb(row)).linkPr("r1", 5, "h5", "newer")).toBe(false)
    expect(row).toMatchObject({ pr_number: 6, head_sha: "old" })
  })

  it("newer: a newer PR replaces an older one, the same PR re-links, a free ticket links", async () => {
    for (const [current, pr, ok] of [[5, 6, true], [6, 6, true], [null, 6, true]] as const) {
      const row = base(current)
      expect(await createSupabaseTicketStore(fakeDb(row)).linkPr("r1", pr, "h", "newer")).toBe(ok)
      expect(row.pr_number).toBe(pr)
    }
  })

  it("keep (default): another PR is never replaced", async () => {
    const row = base(5)
    expect(await createSupabaseTicketStore(fakeDb(row)).linkPr("r1", 6, "h")).toBe(false)
    expect(row.pr_number).toBe(5)
  })

  it("force: replaces any PR (the late close by a merged PR)", async () => {
    const row = base(9)
    expect(await createSupabaseTicketStore(fakeDb(row)).linkPr("r1", 3, "h3", "force")).toBe(true)
    expect(row).toMatchObject({ pr_number: 3, head_sha: "h3" })
  })

  it("does not touch a ticket that is not in work", async () => {
    const row = { ...base(null), status: "done" }
    expect(await createSupabaseTicketStore(fakeDb(row)).linkPr("r1", 3, "h", "force")).toBe(false)
  })

  it("markMergedUnpassed never replaces the record of a newer merged PR, in the statement itself", async () => {
    const older = { ...base(1), merged_pr_number: 2, merged_head_sha: "s2" }
    expect(await createSupabaseTicketStore(fakeDb(older)).markMergedUnpassed("r1", 1, "s1")).toBe(false)
    expect(older).toMatchObject({ pr_number: 1, merged_pr_number: 2, merged_head_sha: "s2" })
    const newer = { ...base(3), merged_pr_number: 2, merged_head_sha: "s2", pr_branch: "b" }
    expect(await createSupabaseTicketStore(fakeDb(newer)).markMergedUnpassed("r1", 3, "s3")).toBe(true)
    expect(newer).toMatchObject({ pr_number: null, pr_branch: null, merged_pr_number: 3, merged_head_sha: "s3" })
    const first = { ...base(1), merged_pr_number: null }
    expect(await createSupabaseTicketStore(fakeDb(first)).markMergedUnpassed("r1", 1, "s1")).toBe(true)
  })
})
