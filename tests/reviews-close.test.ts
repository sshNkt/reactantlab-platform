import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MAX_CLAIMS } from "@/lib/reviews/config"
import { createReviewHooks } from "@/lib/reviews/on-grade"
import { runReview } from "@/lib/reviews/worker"
import { BOT_ID, DIFF, fakeReviewDeps, hashOf, HEAD, HEAD2, memoryReviewStore, openPr, seedPending, testsResult } from "./stubs/review-world"

afterEach(() => vi.restoreAllMocks())
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined)

describe("close_reason", () => {
  it("gave_up: set with the closing write, logged after it", async () => {
    const err = quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = fakeReviewDeps(m)
    f.deps.github.approve = async () => {
      throw new Error("down")
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", github_review_id: null })
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
  })

  /** listReviews answers `before` for the first call (the lookup of the last approve), then `after`. */
  const failingPost = (m: ReturnType<typeof memoryReviewStore>, after: () => Promise<{ id: number; state: string; commitId: string | null; authorId: number | null }[]>) => {
    const f = fakeReviewDeps(m)
    let n = 0
    f.deps.github.listReviews = async () => (++n <= 1 ? [] : after())
    f.deps.github.approve = async () => {
      throw new Error("down")
    }
    return f
  }

  it("gave_up is not written when our approve is on the PR after all (the write of done had failed): done with its id", async () => {
    const err = quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = failingPost(m, async () => [{ id: 55, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }])
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 55, ai_outcome: "error" })
    expect(m.rows.get(id)?.close_reason).toBeNull()
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD}`])
  })

  it("gave_up as before when the check of our approve fails too", async () => {
    const err = quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = failingPost(m, async () => {
      throw new Error("down")
    })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", github_review_id: null })
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
  })

  it("gave_up keeps the text of Ana (ok, same diff hash, attempts 5, the approve fails)", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1, ai_outcome: "ok", comment: "Ana's text", diff_hash: hashOf(DIFF), rubric_scores: { v: 1, summary: "S." } })
    const f = fakeReviewDeps(m)
    f.deps.github.approve = async () => {
      throw new Error("down")
    }
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "ok", comment: "Ana's text", rubric_scores: { summary: "S." }, close_reason: "gave_up" })
  })

  it("stale: the PR was merged before the approve -> done without an approve, close_reason stale, no gave_up", async () => {
    const err = quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { pull: openPr({ state: "closed", merged: true }) })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "stale", github_review_id: null })
    expect(err).not.toHaveBeenCalled()
  })

  it("stale: the head moved on, or the ticket is not in work", async () => {
    for (const [ticket, pull] of [[{ headSha: HEAD2 }, undefined], [{ status: "done" as const }, undefined], [{}, openPr({ headSha: HEAD2 })]] as const) {
      const m = memoryReviewStore()
      const id = await seedPending(m, {}, ticket)
      const f = fakeReviewDeps(m, pull ? { pull } : {})
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "stale" })
    }
  })

  it("stale at the last attempt: the target is gone, closed as stale", async () => {
    const err = quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS }, { status: "done" })
    await runReview(id, fakeReviewDeps(m).deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "stale" })
    expect(err).not.toHaveBeenCalled()
  })

  it("an ordinary review has no close_reason", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    await runReview(id, fakeReviewDeps(m).deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: null })
  })

  it("kai_pr: a done approve of a code_review ticket; a new grade resets it", async () => {
    const m = memoryReviewStore()
    m.ticketTypes.set("t1", "code_review")
    const hooks = createReviewHooks({ store: m.store })
    await hooks.onGradeCounted({ ticket: { id: "t1", type: "code_review" }, userId: "u1", result: testsResult({ ticket: "SLOT-202" }) })
    expect([...m.rows.values()][0]).toMatchObject({ status: "done", close_reason: "kai_pr" })
    m.ticketTypes.set("t1", "feature")
    await hooks.onGradeCounted({ ticket: { id: "t1", type: "feature" }, userId: "u1", result: testsResult({ run: { id: 901, attempt: 1, url: null, completed_at: "x" } }) })
    expect([...m.rows.values()][0]).toMatchObject({ status: "pending", close_reason: null })
  })

  it("is validated when read (an unknown value is a database error)", async () => {
    const { toRow } = await import("@/lib/reviews/row")
    const base = { id: "i", user_id: "u", ticket_run_id: "t", head_sha: HEAD, status: "done", verdict: "approve", updated_at: "x", created_at: "x", attempts: 1, rubric_scores: {} }
    expect(toRow({ ...base, close_reason: "stale" }, "x").close_reason).toBe("stale")
    expect(toRow(base, "x").close_reason).toBeNull()
    expect(() => toRow({ ...base, close_reason: "boom" }, "x")).toThrow()
  })
})

describe("the feed line 'Ana approved'", () => {
  it("is written when the approve id is stored, once per ticket run and commit", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    await runReview(id, fakeReviewDeps(m).deps)
    expect([...m.activities.entries()]).toEqual([[`review_approved:t1:${HEAD}`, { kind: "review_approved", ticket: "SLOT-101", ticketRunId: "t1" }]])
  })

  it("an adopted approve is recorded for its commit; the same commit twice is one line", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { reviews: [{ id: 31, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD}`])
    await m.store.recordApproved({ id: "t1", userId: "u1", sprintRunId: "sr1", code: "SLOT-101" }, HEAD)
    expect(m.activities.size).toBe(1)
  })

  it("a second approve of the same commit (the first was dismissed, a new review id) adds no line", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { github_review_id: 99, ai_outcome: "ok", comment: "kept", diff_hash: hashOf(DIFF) })
    await m.store.recordApproved({ id: "t1", userId: "u1", sprintRunId: "sr1", code: "SLOT-101" }, HEAD)
    await runReview(id, fakeReviewDeps(m, { reviews: [{ id: 99, state: "DISMISSED", commitId: HEAD, authorId: BOT_ID }] }).deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 4242 })
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD}`])
  })

  it("an approve of a new commit of the same ticket run gets its own line", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    await m.store.recordApproved({ id: "t1", userId: "u1", sprintRunId: "sr1", code: "SLOT-101" }, HEAD2)
    await runReview(id, fakeReviewDeps(m).deps)
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD2}`, `review_approved:t1:${HEAD}`])
  })

  it("the stored id is found again on GitHub: no new line", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { github_review_id: 9 })
    await runReview(id, fakeReviewDeps(m, { reviews: [{ id: 9, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] }).deps)
    expect(m.activities.size).toBe(0)
  })

  it("the last approve before gave_up is recorded too", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    await runReview(id, fakeReviewDeps(m).deps)
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD}`])
  })

  it("nothing for a review without an approve (stale, gave_up)", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    await runReview(id, fakeReviewDeps(m, { pull: openPr({ merged: true, state: "closed" }) }).deps)
    expect(m.activities.size).toBe(0)
  })

  it("a failing feed write does not fail the review", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    m.store.recordApproved = async () => {
      throw new Error("db")
    }
    await runReview(id, fakeReviewDeps(m).deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 4242 })
  })
})

describe("migration 20261130120000_rl09_review_screen.sql", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261130120000_rl09_review_screen.sql"), "utf8")
  it("adds close_reason with its check", () => {
    expect(sql).toMatch(/add column close_reason text;/)
    expect(sql).toMatch(/check \(close_reason is null or close_reason in \('gave_up', 'stale', 'kai_pr'\)\)/)
  })
  it("replaces review_upsert_for_grade with the same signature and rules, resetting close_reason on a newer grade", () => {
    expect(sql).toMatch(/create or replace function public\.review_upsert_for_grade\(\s+p_user_id uuid,\s+p_ticket_run_id uuid,\s+p_head_sha text,\s+p_grade_run_id bigint,\s+p_grade_run_attempt integer,\s+p_verdict text,\s+p_block_reason text,\s+p_status text\s+\) returns public\.reviews/)
    expect(sql).toMatch(/\(excluded\.grade_run_id, excluded\.grade_run_attempt\)\s+>/)
    expect(sql).toMatch(/close_reason = excluded\.close_reason/)
    expect(sql).toMatch(/t\.type = 'code_review'\s+\) then 'kai_pr'/)
    expect(sql).not.toMatch(/github_review_id\s*=|comment\s*=|diff_hash\s*=|ai_outcome\s*=/)
  })
  it("extends the activity kinds with the full list plus review_approved", () => {
    const list = sql.slice(sql.indexOf("check (kind in ("))
    for (const kind of ["sprint_started", "joined", "branch_pushed", "pr_opened", "kai_pr_opened", "pr_not_linked", "tests_result", "tests_build_failed", "tests_no_report", "tests_blocked", "merged", "merged_unpassed", "sprint_done", "standup_posted", "review_approved"]) {
      expect(list).toContain(`'${kind}'`)
    }
  })
})
