import { afterEach, describe, expect, it, vi } from "vitest"
import { MAX_REVIEW_DIFF_BYTES } from "@/lib/reviews/config"
import { anaReviewPrompt } from "@/lib/reviews/ana-prompt"
import { resetStubWarning } from "@/lib/reviews/stub-warning"
import { runReview } from "@/lib/reviews/worker"
import { previousFromScores } from "@/lib/reviews/rubrics"
import { DIFF, fakeReviewDeps, hashOf, HEAD, HEAD2, memoryReviewStore, seedPending } from "./stubs/review-world"
import { answer, diffFixture, previousFixture, RUBRICS_GOOD, ticketFixture } from "./stubs/review-fixtures"

afterEach(() => {
  resetStubWarning()
  vi.restoreAllMocks()
})

const ok = (text: string) => ({ kind: "ok", text, callId: "c1", provider: "anthropic" }) as const

/** A review of SLOT-101 with the real prompt, the real ticket text and a diff from the fixtures. */
async function setup(diff: string, text = answer()) {
  const m = memoryReviewStore()
  m.contents.set("t1", ticketFixture())
  const id = await seedPending(m)
  const f = fakeReviewDeps(m, { diff, ai: ok(text) })
  f.deps.prompt = anaReviewPrompt
  return { m, id, f }
}

describe("the review with the real prompt", () => {
  it("stores the comment for the PR and the rubric scores, then approves with that comment", async () => {
    const { m, id, f } = await setup(diffFixture("01-good"))
    await runReview(id, f.deps)
    const row = m.rows.get(id)!
    expect(row).toMatchObject({ status: "done", ai_outcome: "ok" })
    expect(row.comment).toContain("— Ana, Tech Lead")
    expect(row.comment?.endsWith("<sub>These don't block your merge. Tests do.</sub>")).toBe(true)
    expect(row.rubric_scores).toMatchObject({ v: 1, summary: expect.any(String), remarks: [], previous: false, rubrics: RUBRICS_GOOD })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: row.comment }])
    const params = f.ai.mock.calls[0][0]
    expect(params.cacheablePrefix).toContain(ticketFixture().reviewNotes as string)
    expect(params.system).toBe("")
  })

  it("an answer with the reference code is an error without a comment", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { m, id, f } = await setup(diffFixture("02-filter-on-page"), answer({ summary: "Use .where(eq(services.isActive, true)) instead." }))
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", comment: null, ai_call_id: null, status: "done" })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
  })

  it("gives the previous review of the same ticket run to the model on a repeated review", async () => {
    const { m, id, f } = await setup(diffFixture("06-second-review"))
    const prev = previousFixture()
    const earlier = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD2, gradeRunId: 800, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
    Object.assign(m.rows.get(earlier.id)!, { ai_outcome: "ok", rubric_scores: { v: 1, summary: prev.summary, remarks: prev.remarks, rubrics: RUBRICS_GOOD }, comment: "old" })
    await runReview(id, f.deps)
    const content = f.ai.mock.calls[0][0].messages[0].content
    expect(content).toContain("<previous_review>")
    expect(content).toContain(prev.summary)
    expect(m.rows.get(id)!.rubric_scores).toMatchObject({ previous: true })
  })

  it("without a previous review there is no previous block and previous is false", async () => {
    const { m, id, f } = await setup(diffFixture("01-good"))
    await runReview(id, f.deps)
    expect(m.rows.get(id)!.rubric_scores).toMatchObject({ previous: false })
    expect(f.ai.mock.calls[0][0].messages[0].content).not.toContain("<previous_review>")
  })

  it("a record without the previous flag (written earlier) is still read as a previous review", () => {
    expect(previousFromScores({ v: 1, summary: "Old.", remarks: [{ rubric: "structure", text: "x" }], rubrics: RUBRICS_GOOD })).toEqual({ summary: "Old.", remarks: [{ rubric: "structure", text: "x" }] })
    expect(previousFromScores({ v: 1, summary: "New.", remarks: [], previous: true })).toEqual({ summary: "New.", remarks: [] })
  })

  it("a reused review copies the rubric scores of its source with its flag", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const earlier = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD2, gradeRunId: 800, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
    const scores = { v: 1, summary: "S.", remarks: [], previous: true }
    Object.assign(m.rows.get(earlier.id)!, { ai_outcome: "ok", comment: "c", diff_hash: hashOf(DIFF), rubric_scores: scores })
    await runReview(id, fakeReviewDeps(m).deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "reused", rubric_scores: scores })
  })

  it("without the ticket content: error, no AI call", async () => {
    const { m, id, f } = await setup(diffFixture("01-good"))
    m.contents.set("t1", null)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", comment: null, status: "done" })
  })

  it("a cut answer (max_tokens) is logged as a code and is an error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "error", code: "max_tokens" } })
    await runReview(id, f.deps)
    expect(warn).toHaveBeenCalledWith("[reviews] ai_incomplete code=max_tokens")
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", comment: null })
  })
})

describe("the size limit of the diff for the AI", () => {
  const bigAdd = (bytes: number) => `diff --git a/lib/big.ts b/lib/big.ts\n--- a/lib/big.ts\n+++ b/lib/big.ts\n@@ -0,0 +1,1 @@\n+${"x".repeat(bytes)}\n`
  const bigLock = (bytes: number) => `diff --git a/package-lock.json b/package-lock.json\n+${"y".repeat(bytes)}\n`

  it("above MAX_REVIEW_DIFF_BYTES (60 KB): too_large without an AI call, still approved by the tests", async () => {
    const { m, id, f } = await setup(bigAdd(MAX_REVIEW_DIFF_BYTES + 1))
    await runReview(id, f.deps)
    expect(MAX_REVIEW_DIFF_BYTES).toBe(60_000)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "too_large", comment: null, status: "done" })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
  })

  it("with a Drizzle snapshot: the filtered diff above 60 KB is still too_large, and a huge snapshot alone is cut", async () => {
    const snap = (bytes: number) => `diff --git a/drizzle/meta/0001_snapshot.json b/drizzle/meta/0001_snapshot.json\n+${"s".repeat(bytes)}\n`
    // Raw diff above 60 KB, filtered diff just under it: without the filter this would be too_large, with it the AI is called.
    const edge = await setup(bigAdd(MAX_REVIEW_DIFF_BYTES - 300) + snap(1000))
    await runReview(edge.id, edge.f.deps)
    expect(edge.f.ai).toHaveBeenCalledTimes(1)
    expect(edge.m.rows.get(edge.id)).toMatchObject({ ai_outcome: "ok" })
    const big = await setup(bigAdd(MAX_REVIEW_DIFF_BYTES + 1) + snap(1000))
    await runReview(big.id, big.f.deps)
    expect(big.f.ai).not.toHaveBeenCalled()
    expect(big.m.rows.get(big.id)).toMatchObject({ ai_outcome: "too_large", comment: null, status: "done" })
    const small = await setup(diffFixture("01-good") + snap(150_000))
    await runReview(small.id, small.f.deps)
    expect(small.f.ai).toHaveBeenCalledTimes(1)
    expect(small.f.ai.mock.calls[0][0].messages[0].content).toContain("(drizzle snapshot drizzle/meta/0001_snapshot.json changed,")
  })

  it("is checked after the lock files are cut: a huge lock file does not make the review too large", async () => {
    const { m, id, f } = await setup(diffFixture("01-good") + bigLock(150_000))
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    const content = f.ai.mock.calls[0][0].messages[0].content
    expect(content).toContain("(lockfile package-lock.json changed,")
    expect(content).not.toContain("yyyyyyyyyy")
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "ok" })
  })
})

describe("AI switched off by the owner", () => {
  it("is recorded as stub without the stub warning, also in production", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "disabled" }, env: { NODE_ENV: "production", ANTHROPIC_API_KEY: "" } })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "stub", comment: null, status: "done" })
    expect(err).not.toHaveBeenCalled()
  })
})

describe("Drizzle snapshots (RL-19)", () => {
  const snapshot = (bytes: number) => `diff --git a/drizzle/meta/0001_snapshot.json b/drizzle/meta/0001_snapshot.json\n+${"z".repeat(bytes)}\n`

  it("are cut for the AI, the hash stays the hash of the raw diff and the limit uses the filtered diff", async () => {
    const raw = diffFixture("01-good") + snapshot(100_000)
    const { m, id, f } = await setup(raw)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    const content = f.ai.mock.calls[0][0].messages[0].content
    expect(content).toContain("(drizzle snapshot drizzle/meta/0001_snapshot.json changed,")
    expect(content).not.toContain("zzzzzzzzzz")
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "ok", diff_hash: hashOf(raw) })
  })
})
