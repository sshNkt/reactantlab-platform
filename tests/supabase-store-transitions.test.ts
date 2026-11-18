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
    const out = await createSupabaseTicketStore(db).linkPr("r1", { pr: 5, headSha: "h5", base: "main", prBranch: "slot-101-x" })
    expect(rpc).toHaveBeenCalledWith("ticket_link_pr", { p_ticket_run_id: "r1", p_pr: 5, p_head_sha: "h5", p_base: "main", p_pr_branch: "slot-101-x", p_mode: "keep" })
    expect(out).toEqual({ linked: true, previous_pr: 4, head_changed: true })
  })

  it("linkPr: a refusal is not an error", async () => {
    const { db } = fakeDb({ linked: false, previous_pr: null, head_changed: false, reason: "base" })
    expect(await createSupabaseTicketStore(db).linkPr("r1", { pr: 5, headSha: "h", base: "dev", prBranch: null, mode: "newer" })).toEqual({ linked: false, previous_pr: null, head_changed: false })
  })

  it("unlinkPr -> ticket_unlink_pr", async () => {
    const { db, rpc } = fakeDb({ unlinked: true })
    expect(await createSupabaseTicketStore(db).unlinkPr("r1", 5)).toBe(true)
    expect(rpc).toHaveBeenCalledWith("ticket_unlink_pr", { p_ticket_run_id: "r1", p_pr: 5 })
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
      return { out: createSupabaseTicketStore(db).mergeTicket("r1", { pr: 5, headSha: "h", mergedAt: "2027-01-12T10:00:00.000Z", repoUrl: "https://github.com/o/r" }), rpc }
    }
    const one = calls({ result: "done" })
    expect(await one.out).toBe("done")
    expect(one.rpc).toHaveBeenCalledWith("ticket_merge", { p_ticket_run_id: "r1", p_pr: 5, p_head_sha: "h", p_merged_at: "2027-01-12T10:00:00.000Z", p_repo_url: "https://github.com/o/r" })
    expect(await calls({ result: "locked" }).out).toBe("ignored")
    expect(await calls({ result: "already_done" }).out).toBe("already_done")
  })

  it("settleSprint -> sprint_settle", async () => {
    const { db, rpc } = fakeDb({ opened: true, completed: false })
    expect(await createSupabaseTicketStore(db).settleSprint("sr1")).toEqual({ opened: true, completed: false })
    expect(rpc).toHaveBeenCalledWith("sprint_settle", { p_sprint_run_id: "sr1" })
  })

  it("an rpc error is thrown with the function name; an unknown outcome is an error too", async () => {
    await expect(createSupabaseTicketStore(fakeDb(null, { message: "boom" }).db).unlinkPr("r1", 5)).rejects.toThrow("rpc ticket_unlink_pr: boom")
    await expect(createSupabaseTicketStore(fakeDb({ outcome: "weird" }).db).applyTestRun("r1", { pr: 5, headSha: "h", runId: 1, attempt: 1, result, nextStatus: "in_review" })).rejects.toThrow("unexpected outcome")
  })

  it("a boolean field of the answer must be a boolean (a missing or odd value is an error, not false)", async () => {
    const store = (reply: unknown) => createSupabaseTicketStore(fakeDb(reply).db)
    await expect(store({ linked: "true", previous_pr: null, head_changed: false }).linkPr("r1", { pr: 1, headSha: "h", base: "main", prBranch: null })).rejects.toThrow("unexpected outcome")
    await expect(store({ linked: true, previous_pr: "4", head_changed: false }).linkPr("r1", { pr: 1, headSha: "h", base: "main", prBranch: null })).rejects.toThrow("unexpected outcome")
    await expect(store({}).unlinkPr("r1", 1)).rejects.toThrow("unexpected outcome")
    await expect(store({ opened: true }).settleSprint("sr1")).rejects.toThrow("unexpected outcome")
  })
})
