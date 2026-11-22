import { describe, expect, it, vi } from "vitest"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { TestsResult } from "@/lib/tickets/types"

/** Fake of the Supabase client that records rpc calls and answers with `reply`. */
function fakeDb(reply: unknown, error: { message: string } | null = null) {
  const rpc = vi.fn(async () => ({ data: reply, error }))
  return { db: { rpc } as never, rpc }
}

const result = { version: 1, status: "passed", error_kind: null, block_reason: null, passed: 3, total: 3, head_sha: "h", pr_number: 5, ticket: "SLOT-101", run: { id: 7, attempt: 1, url: null, completed_at: "x" }, criteria: [] } as TestsResult

describe("transition functions are called through rpc with the documented arguments", () => {
  it("linkPr -> ticket_link_pr (mode defaults to keep) and reads the outcome", async () => {
    const { db, rpc } = fakeDb({ linked: true, previous_pr: 4, head_changed: true })
    const out = await createSupabaseTicketStore(db).linkPr("r1", { pr: 5, headSha: "h5", base: "main", prBranch: "slot-101-x", observedAt: "2027-01-12T10:00:00.000Z" })
    expect(rpc).toHaveBeenCalledWith("ticket_link_pr", { p_ticket_run_id: "r1", p_pr: 5, p_head_sha: "h5", p_base: "main", p_pr_branch: "slot-101-x", p_mode: "keep", p_observed_at: "2027-01-12T10:00:00.000Z", p_expected_revision: null })
    expect(out).toEqual({ linked: true, previous_pr: 4, head_changed: true, reason: null, revision: null })
  })

  it("linkPr: a refusal is not an error", async () => {
    const { db } = fakeDb({ linked: false, previous_pr: null, head_changed: false, reason: "base" })
    expect(await createSupabaseTicketStore(db).linkPr("r1", { pr: 5, headSha: "h", base: "dev", prBranch: null, observedAt: "2027-01-12T10:00:00.000Z", mode: "newer" })).toEqual({ linked: false, previous_pr: null, head_changed: false, reason: "base", revision: null })
  })

  it("unlinkPr -> ticket_unlink_pr", async () => {
    const { db, rpc } = fakeDb({ unlinked: true })
    expect(await createSupabaseTicketStore(db).unlinkPr("r1", 5, "2027-01-12T10:00:00.000Z")).toEqual({ unlinked: true, reason: null, revision: null })
    expect(rpc).toHaveBeenCalledWith("ticket_unlink_pr", { p_ticket_run_id: "r1", p_pr: 5, p_observed_at: "2027-01-12T10:00:00.000Z", p_expected_revision: null })
  })

  it("applyTestRun -> ticket_apply_run with the PR; a blocked run sends p_block", async () => {
    const { db, rpc } = fakeDb({ outcome: "applied" })
    const out = await createSupabaseTicketStore(db).applyTestRun("r1", { pr: 5, headSha: "h", runId: 7, attempt: 2, result, nextStatus: "in_progress", countAttempt: false })
    expect(out).toBe("applied")
    expect(rpc).toHaveBeenCalledWith("ticket_apply_run", { p_ticket_run_id: "r1", p_pr: 5, p_head_sha: "h", p_run_id: 7, p_attempt: 2, p_result: result, p_status: "in_progress", p_block: true })
  })

  it("mergeTicket -> ticket_merge; locked and unknown ticket runs read as ignored", async () => {
    const calls = (reply: unknown) => {
      const { db, rpc } = fakeDb(reply)
      return { out: createSupabaseTicketStore(db).mergeTicket("r1", { pr: 5, headSha: "h", mergedAt: "2027-01-12T10:00:00.000Z", repoUrl: "https://github.com/o/r", observedAt: "2027-01-12T10:00:00.000Z" }), rpc }
    }
    const one = calls({ result: "done" })
    expect(await one.out).toBe("done")
    expect(one.rpc).toHaveBeenCalledWith("ticket_merge", { p_ticket_run_id: "r1", p_pr: 5, p_head_sha: "h", p_merged_at: "2027-01-12T10:00:00.000Z", p_repo_url: "https://github.com/o/r", p_observed_at: "2027-01-12T10:00:00.000Z" })
    expect(await calls({ result: "locked" }).out).toBe("ignored")
    expect(await calls({ result: "already_done" }).out).toBe("already_done")
  })

  it("the time refusals are read strictly: stale and same_time_conflict", async () => {
    const link = { pr: 5, headSha: "h", base: "main", prBranch: null, observedAt: "2027-01-12T10:00:00.000Z" }
    for (const reason of ["stale", "same_time_conflict"] as const) {
      const revision = reason === "same_time_conflict" ? { revision: 4 } : {}
      expect(await createSupabaseTicketStore(fakeDb({ linked: false, previous_pr: 5, head_changed: false, reason, ...revision }).db).linkPr("r1", link)).toMatchObject({ linked: false, reason, revision: revision.revision ?? null })
      expect(await createSupabaseTicketStore(fakeDb({ unlinked: false, reason, ...revision }).db).unlinkPr("r1", 5, "2027-01-12T10:00:00.000Z")).toEqual({ unlinked: false, reason, revision: revision.revision ?? null })
      if (reason === "stale") expect(await createSupabaseTicketStore(fakeDb({ result: reason }).db).mergeTicket("r1", { pr: 5, headSha: "h", mergedAt: "2027-01-12T10:00:00.000Z", repoUrl: "https://github.com/o/r", observedAt: "2027-01-12T10:00:00.000Z" })).toBe(reason)
    }
    await expect(createSupabaseTicketStore(fakeDb({ linked: false, previous_pr: null, head_changed: false, reason: "weird" }).db).linkPr("r1", link)).rejects.toThrow("unexpected outcome")
    await expect(createSupabaseTicketStore(fakeDb({ linked: true, previous_pr: null, head_changed: false, reason: "stale" }).db).linkPr("r1", link)).rejects.toThrow("unexpected outcome")
    // The conflict must carry a revision (a non-negative integer); a revision without a conflict is not expected either.
    for (const bad of [undefined, -1, 1.5, "4", null]) {
      await expect(createSupabaseTicketStore(fakeDb({ linked: false, previous_pr: 5, head_changed: false, reason: "same_time_conflict", revision: bad }).db).linkPr("r1", link)).rejects.toThrow("unexpected outcome")
      await expect(createSupabaseTicketStore(fakeDb({ unlinked: false, reason: "same_time_conflict", revision: bad }).db).unlinkPr("r1", 5, "2027-01-12T10:00:00.000Z")).rejects.toThrow("unexpected outcome")
    }
    await expect(createSupabaseTicketStore(fakeDb({ linked: false, previous_pr: 5, head_changed: false, reason: "stale", revision: 4 }).db).linkPr("r1", link)).rejects.toThrow("unexpected outcome")
    await expect(createSupabaseTicketStore(fakeDb({ unlinked: false, reason: "weird" }).db).unlinkPr("r1", 5, "2027-01-12T10:00:00.000Z")).rejects.toThrow("unexpected outcome")
  })

  it("a re-read snapshot is sent with p_expected_revision", async () => {
    const at = "2027-01-12T10:00:00.000Z"
    const a = fakeDb({ linked: true, previous_pr: 5, head_changed: true })
    await createSupabaseTicketStore(a.db).linkPr("r1", { pr: 5, headSha: "h", base: "main", prBranch: null, observedAt: at, expectedRevision: 7 })
    expect(a.rpc).toHaveBeenCalledWith("ticket_link_pr", expect.objectContaining({ p_expected_revision: 7 }))
    const b = fakeDb({ unlinked: true })
    await createSupabaseTicketStore(b.db).unlinkPr("r1", 5, at, 7)
    expect(b.rpc).toHaveBeenCalledWith("ticket_unlink_pr", { p_ticket_run_id: "r1", p_pr: 5, p_observed_at: at, p_expected_revision: 7 })
  })

  it("settleSprint -> sprint_settle", async () => {
    const { db, rpc } = fakeDb({ opened: true, completed: false })
    expect(await createSupabaseTicketStore(db).settleSprint("sr1")).toEqual({ opened: true, completed: false })
    expect(rpc).toHaveBeenCalledWith("sprint_settle", { p_sprint_run_id: "sr1" })
  })

  it("an rpc error is thrown with the function name; an unknown outcome is an error too", async () => {
    await expect(createSupabaseTicketStore(fakeDb(null, { message: "boom" }).db).unlinkPr("r1", 5, "2027-01-12T10:00:00.000Z")).rejects.toThrow("rpc ticket_unlink_pr: boom")
    await expect(createSupabaseTicketStore(fakeDb({ outcome: "weird" }).db).applyTestRun("r1", { pr: 5, headSha: "h", runId: 1, attempt: 1, result, nextStatus: "in_review" })).rejects.toThrow("unexpected outcome")
  })

  it("a boolean field of the answer must be a boolean (a missing or odd value is an error, not false)", async () => {
    const store = (reply: unknown) => createSupabaseTicketStore(fakeDb(reply).db)
    await expect(store({ linked: "true", previous_pr: null, head_changed: false }).linkPr("r1", { pr: 1, headSha: "h", base: "main", prBranch: null, observedAt: "2027-01-12T10:00:00.000Z" })).rejects.toThrow("unexpected outcome")
    await expect(store({ linked: true, previous_pr: "4", head_changed: false }).linkPr("r1", { pr: 1, headSha: "h", base: "main", prBranch: null, observedAt: "2027-01-12T10:00:00.000Z" })).rejects.toThrow("unexpected outcome")
    await expect(store({}).unlinkPr("r1", 1, "2027-01-12T10:00:00.000Z")).rejects.toThrow("unexpected outcome")
    await expect(store({ opened: true }).settleSprint("sr1")).rejects.toThrow("unexpected outcome")
  })
})

describe("setBranch filter", () => {
  /** Fake of the query builder: from().update().eq().or() records the filter string and resolves without error. */
  function fakeQuery() {
    const or = vi.fn(async () => ({ error: null }))
    const eq = vi.fn(() => ({ or }))
    const update = vi.fn(() => ({ eq }))
    const from = vi.fn(() => ({ update }))
    return { db: { from } as never, or, update }
  }

  it("a plain branch is quoted in the filter, the write happens only if the branch changes", async () => {
    const { db, or, update } = fakeQuery()
    await createSupabaseTicketStore(db).setBranch("r1", "slot-101-a")
    expect(update).toHaveBeenCalledWith({ branch: "slot-101-a" })
    expect(or).toHaveBeenCalledWith('branch.is.null,branch.neq."slot-101-a"')
  })

  it("a branch with a quote and a comma is escaped so it stays one value of the filter", async () => {
    const { db, or } = fakeQuery()
    await createSupabaseTicketStore(db).setBranch("r1", 'slot-101-a"b,c')
    expect(or).toHaveBeenCalledWith('branch.is.null,branch.neq."slot-101-a\\"b,c"')
  })
})
