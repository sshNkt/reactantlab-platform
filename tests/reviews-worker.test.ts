import { afterEach, describe, expect, it, vi } from "vitest"
import { MAX_ATTEMPTS } from "@/lib/reviews/config"
import { drainPendingReviews } from "@/lib/reviews/drain"
import { resetStubWarning } from "@/lib/reviews/stub-warning"
import { runReview } from "@/lib/reviews/worker"
import { baseTicket, BOT_ID, DIFF, fakeReviewDeps, hashOf, HEAD, HEAD2, memoryReviewStore, openPr, seedPending, testsResult } from "./stubs/review-world"

afterEach(() => {
  resetStubWarning()
  vi.restoreAllMocks()
})

describe("claim_review (replayed)", () => {
  it("takes a pending row, counts the attempt, refuses a live lease, takes an expired one, ignores a done row", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const first = await m.store.claim(id, 180)
    expect(first).toMatchObject({ attempts: 1 })
    expect(first?.lease_token).not.toBeNull()
    expect(await m.store.claim(id, 180)).toBeNull()
    m.clock.now += 181_000
    expect(await m.store.claim(id, 180)).toMatchObject({ attempts: 2 })
    m.rows.get(id)!.status = "done"
    m.clock.now += 181_000
    expect(await m.store.claim(id, 180)).toBeNull()
    expect(await m.store.claim("missing", 180)).toBeNull()
  })
})

describe("runReview: the normal path", () => {
  it("posts the approve for the head of the record, stores the AI result before GitHub, then marks done", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    const orderAtApprove: string[] = []
    const approve = f.deps.github.approve
    f.deps.github.approve = async (...args) => {
      orderAtApprove.push(`${m.rows.get(id)!.ai_outcome}/${m.rows.get(id)!.comment}/${m.rows.get(id)!.status}`)
      return approve(...args)
    }
    await runReview(id, f.deps)
    expect(orderAtApprove).toEqual(["ok/Nice work./pending"])
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "ok", comment: "Nice work.", ai_call_id: "call-1", diff_hash: hashOf(DIFF), github_review_id: 4242 })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "Nice work." }])
  })

  it("with github_review_id stored and the same approve still APPROVED on GitHub, it is not posted again", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { github_review_id: 99, ai_outcome: "ok", comment: "kept", diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m, { reviews: [{ id: 99, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(f.calls.listReviews).toBe(1)
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 99 })
  })

  it("A approved (R1), then R1 was DISMISSED on GitHub and the row is pending again: a new approve R2 is posted and stored", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { github_review_id: 99, ai_outcome: "ok", comment: "kept", diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m, { reviews: [{ id: 99, state: "DISMISSED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "kept" }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 4242 })
    expect([...m.activities.keys()]).toEqual([`review_approved:t1:${HEAD}`])
  })

  it.each(["ok", "reused"] as const)("%s with the same diff hash: the AI is not called, the own comment is used", async (outcome) => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { ai_outcome: outcome, comment: "own text", diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "own text" }])
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: outcome, comment: "own text" })
  })

  it("a review of another commit with the same diff is reused (copy of comment and rubric), no AI call", async () => {
    const m = memoryReviewStore()
    const earlier = await seedPending(m)
    Object.assign(m.rows.get(earlier)!, { head_sha: HEAD2, status: "done", ai_outcome: "ok", comment: "earlier text", rubric_scores: { clarity: 4 }, diff_hash: hashOf(DIFF) })
    const id = (await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 901, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })).id
    m.tickets.set("t1", baseTicket({ testsResult: testsResult({ run: { id: 901, attempt: 1, url: null, completed_at: "x" } }) }))
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "reused", reused_from: earlier, comment: "earlier text", rubric_scores: { clarity: 4 }, status: "done" })
    expect(f.calls.approve[0].commitId).toBe(HEAD)
  })

  it("a chain of copies: A ok, B reused from A, C finds B and points at A (reused_from is the original)", async () => {
    const m = memoryReviewStore()
    const a = await seedPending(m)
    Object.assign(m.rows.get(a)!, { head_sha: HEAD2, status: "done", ai_outcome: "ok", comment: "original", rubric_scores: { clarity: 4 }, diff_hash: hashOf(DIFF) })
    const b = (await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: "b".repeat(40), gradeRunId: 901, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })).id
    Object.assign(m.rows.get(b)!, { ai_outcome: "reused", reused_from: a, comment: "original", rubric_scores: { clarity: 4 }, diff_hash: hashOf(DIFF) })
    // Only B can be found for C: A goes behind B in the lookup order of the stub, and B is what the store returns first.
    const rowA = m.rows.get(a)!
    m.rows.delete(a)
    m.rows.set(a, rowA)
    const c = (await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 902, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })).id
    m.tickets.set("t1", baseTicket({ testsResult: testsResult({ run: { id: 902, attempt: 1, url: null, completed_at: "x" } }) }))
    const f = fakeReviewDeps(m)
    await runReview(c, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(c)).toMatchObject({ ai_outcome: "reused", reused_from: a, comment: "original", status: "done" })
  })

  it.each([
    [{ kind: "limit", reason: "review_limit" }, "limit"],
    [{ kind: "budget", scope: "global" }, "budget"],
    [{ kind: "error", code: "timeout" }, "error"],
    [{ kind: "too_large" }, "too_large"],
    [{ kind: "disabled" }, "stub"],
    [{ kind: "ok", text: "fake", callId: "c9", provider: "stub" }, "stub"],
  ] as const)("AI result %j: approve by the tests without a comment (outcome %s)", async (ai, outcome) => {
    const m = memoryReviewStore()
    // a text of an older diff must not survive an outcome without text
    const id = await seedPending(m, { comment: "old", ai_outcome: "ok", diff_hash: "other" })
    const f = fakeReviewDeps(m, { ai })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: outcome, comment: null, status: "done", github_review_id: 4242 })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
  })

  it("a diff above the size limit: too_large without an AI call, still approved", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { diff: "too_large" })
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "too_large", status: "done" })
    expect(f.calls.approve).toHaveLength(1)
  })

  it("an unusable answer (parse null) is an error without a comment", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "ok", text: "  ", callId: "c1", provider: "anthropic" } })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", comment: null, ai_call_id: "c1" })
  })
})

describe("stub in production", () => {
  it("approves by the tests and logs a loud error once per process, without the key", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const ai = { kind: "ok", text: "fake", callId: "c", provider: "stub" } as const
    const f = fakeReviewDeps(m, { ai, env: { NODE_ENV: "production", ANTHROPIC_API_KEY: "" } })
    for (const diff of ["a", "b"]) {
      m.rows.clear()
      const id = await seedPending(m)
      f.state.diff = diff
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ ai_outcome: "stub", status: "done" })
    }
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toContain("ANTHROPIC_API_KEY is not set")
  })

  it("is quiet outside production", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const f = fakeReviewDeps(m, { ai: { kind: "ok", text: "fake", callId: "c", provider: "stub" }, env: { NODE_ENV: "development" } })
    await runReview(await seedPending(m), f.deps)
    expect(err).not.toHaveBeenCalled()
  })
})

describe("attempts", () => {
  it("after three claims that did not finish the AI is not called (the fourth claim finishes by the tests)", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const row = await m.store.claim(id, 180)
      expect(row?.attempts).toBe(i + 1)
      m.clock.now += 181_000
    }
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ attempts: MAX_ATTEMPTS + 1, ai_outcome: "error", comment: null, status: "done" })
    expect(f.calls.approve).toHaveLength(1)
  })

  it("the third claim still calls the AI", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      await m.store.claim(id, 180)
      m.clock.now += 181_000
    }
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
  })
})

describe("the lease and the grade that replaces the record", () => {
  it("another lease token cannot write: the worker stops before the approve", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    m.hooks.beforeUpdate = () => {
      m.rows.get(id)!.lease_token = "someone-else"
    }
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)!.status).toBe("pending")
  })

  it("a new grade between the AI result and the approve resets the row: nothing is posted", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    m.hooks.beforeUpdate = () => {
      m.hooks.beforeUpdate = undefined
      void m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 900, gradeRunAttempt: 2, verdict: "approve", blockReason: null, status: "pending" })
    }
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "pending", lease_token: null, attempts: 0 })
  })

  it("a live lease of another worker: nothing happens", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    await m.store.claim(id, 180)
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.calls.getPull).toBe(0)
    expect(f.calls.approve).toEqual([])
  })
})

describe("the approve on GitHub", () => {
  it("an approve of our bot for this commit that is on the PR already is adopted, not posted twice", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const reviews = [
      { id: 1, state: "APPROVED", commitId: HEAD2, authorId: BOT_ID },
      { id: 2, state: "APPROVED", commitId: HEAD, authorId: 5 },
      { id: 3, state: "COMMENTED", commitId: HEAD, authorId: BOT_ID },
      { id: 4, state: "APPROVED", commitId: HEAD, authorId: BOT_ID },
    ]
    const f = fakeReviewDeps(m, { reviews })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ github_review_id: 4, status: "done" })
  })

  it("an approve for an older commit does not count: a new one is posted for the head of the record", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { reviews: [{ id: 1, state: "APPROVED", commitId: HEAD2, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.approve.map((a) => a.commitId)).toEqual([HEAD])
  })
})

describe("the review of the AI is booked on the sprint run", () => {
  it("callAi gets the sprint run of the ticket", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, {}, { sprintRunId: "sr-77" })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledWith(expect.objectContaining({ purpose: "review", sprintRunId: "sr-77", ticketRunId: "t1" }))
  })
})

describe("a review that no longer matches the PR is closed without action", () => {
  const cases: [string, (m: ReturnType<typeof memoryReviewStore>) => void, Parameters<typeof fakeReviewDeps>[1]][] = [
    ["the ticket has another head", (m) => m.tickets.set("t1", baseTicket({ headSha: HEAD2 })), {}],
    ["the grade pair is not the stored result", (m) => m.tickets.set("t1", baseTicket({ testsResult: testsResult({ run: { id: 901, attempt: 1, url: null, completed_at: "x" } }) })), {}],
    ["the ticket is done", (m) => m.tickets.set("t1", baseTicket({ status: "done" })), {}],
    ["the ticket has no result", (m) => m.tickets.set("t1", baseTicket({ testsResult: null })), {}],
    ["the PR is closed", () => undefined, { pull: openPr({ state: "closed" }) }],
    ["the PR has a newer head", () => undefined, { pull: openPr({ headSha: HEAD2 }) }],
    ["the PR is gone", () => undefined, { pull: null }],
    ["the PR goes into another branch", () => undefined, { pull: openPr({ baseRef: "dev" }) }],
    ["the PR comes from a fork", () => undefined, { pull: openPr({ headRepoId: 2 }) }],
    ["the head repository was deleted", () => undefined, { pull: openPr({ headRepoId: null }) }],
    ["the PR is not in the learner's repository", () => undefined, { pull: openPr({ headRepoId: 2, baseRepoId: 2 }) }],
  ]
  it.each(cases)("%s", async (_name, arrange, opts) => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    arrange(m)
    const f = fakeReviewDeps(m, opts)
    await runReview(id, f.deps)
    expect(m.rows.get(id)!.status).toBe("done")
    expect(f.ai).not.toHaveBeenCalled()
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)!.github_review_id).toBeNull()
  })

  it("a changes_requested record is never approved", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { verdict: "changes_requested", block_reason: "tests_failed" })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)!.status).toBe("done")
  })
})

describe("never throws, logs codes only", () => {
  it("a GitHub failure leaves the row pending with its lease and logs a code without the provider text", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw Object.assign(new Error("secret diff body https://api.github.com/x"), { status: 502 })
    }
    await expect(runReview(id, f.deps)).resolves.toBeUndefined()
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: 1 })
    const line = String(err.mock.calls[0][0])
    expect(line).toContain("github_http status=502")
    expect(line).not.toContain("secret")
  })

  it("does nothing while the pipeline is off", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.live = false
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ attempts: 0, status: "pending" })
    expect(await drainPendingReviews(f.deps)).toBe(0)
  })
})

describe("drainPendingReviews", () => {
  it("runs pending rows with an expired or empty lease, at most `limit`", async () => {
    const m = memoryReviewStore()
    const a = await seedPending(m)
    const f = fakeReviewDeps(m)
    await m.store.claim(a, 180) // live lease: skipped
    expect(await drainPendingReviews(f.deps, 1)).toBe(0)
    m.clock.now += 181_000 // expired
    expect(await drainPendingReviews(f.deps, 1)).toBe(1)
    expect(m.rows.get(a)!.status).toBe("done")
    expect(await drainPendingReviews(f.deps, 1)).toBe(0)
  })
})
