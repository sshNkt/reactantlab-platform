import { afterEach, describe, expect, it, vi } from "vitest"
import type { CallAiResult } from "@/lib/ai/call-ai"
import { MAX_ATTEMPTS, MAX_CLAIMS, MAX_CLAIMS_HARD, RATE_LIMIT_REFUND_WINDOW_MS } from "@/lib/reviews/config"
import type { ReviewDeps } from "@/lib/reviews/types"
import { runReview } from "@/lib/reviews/worker"
import { GithubRateLimitError, SECONDARY_LIMIT_MIN_WAIT_SECONDS } from "@/lib/tickets/errors"
import { BOT_ID, DIFF, fakeReviewDeps, hashOf, HEAD, HEAD2, memoryReviewStore, seedPending } from "./stubs/review-world"

afterEach(() => vi.restoreAllMocks())
const quiet = () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
}

/** A newer grade run of the same commit: the row is reset and the ticket carries the result of that run. */
async function regrade(m: ReturnType<typeof memoryReviewStore>): Promise<void> {
  const ticket = m.tickets.get("t1")!
  m.tickets.set("t1", { ...ticket, testsResult: ticket.testsResult && { ...ticket.testsResult, run: { ...ticket.testsResult.run, id: 901 } } })
  await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 901, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })
}

/** A finished row of the same ticket run at another commit. */
async function otherRow(m: ReturnType<typeof memoryReviewStore>, over: Record<string, unknown>) {
  const r = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD2, gradeRunId: 800, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
  Object.assign(m.rows.get(r.id)!, over)
  return r.id
}

const timeout: CallAiResult = { kind: "error", code: "timeout" }

describe("RL-38 S1: an answer that never came is not paid for in the sense of rule 3b", () => {
  it.each([["timeout"], ["connection"]])("%s: no call id is kept; after a GitHub failure the next claim calls the AI again", async (code) => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "error", code } })
    const list = f.deps.github.listReviews
    let first = true
    f.deps.github.listReviews = async (...a) => {
      if (first) {
        first = false
        throw new Error("github down")
      }
      return list(...a)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", ai_outcome: "error", ai_call_id: null })
    m.clock.now += 6 * 60_000
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(2)
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_call_id: null })
  })

  it("a new grade after a timeout calls the AI again", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: timeout })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_call_id: null })
    await regrade(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(2)
  })
})

describe("RL-38 Q3: only a stable paid error keeps its call id", () => {
  it.each([["max_tokens"], ["refusal"], ["context_exceeded"]])("%s is stored with its id and not called again for the same row", async (code) => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "error", code, callId: "paid-1" } })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", ai_call_id: "paid-1" })
    await regrade(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
  })

  it("the same diff at another head (amend, rebase) is not paid for again; the id is not copied", async () => {
    quiet()
    const m = memoryReviewStore()
    await otherRow(m, { ai_outcome: "error", ai_call_id: "paid-1", diff_hash: hashOf(DIFF) })
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "error", ai_call_id: null, diff_hash: hashOf(DIFF) })
  })

  it("another diff at another head is called", async () => {
    quiet()
    const m = memoryReviewStore()
    await otherRow(m, { ai_outcome: "error", ai_call_id: "paid-1", diff_hash: hashOf("another diff") })
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["an empty answer", { kind: "error", code: "empty", callId: "paid-2" } as CallAiResult],
    ["another stop reason", { kind: "error", code: "stop_tool_use", callId: "paid-2" } as CallAiResult],
    ["an unparsed ok answer", { kind: "ok", text: "  ", callId: "paid-2", provider: "anthropic" } as CallAiResult],
  ])("%s: no id is kept, the next claim calls the AI again", async (_name, ai) => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai })
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "error", ai_call_id: null })
    await regrade(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(2)
  })

  it("a text of Ana for the same diff in another row is reused before the paid-error rule", async () => {
    quiet()
    const m = memoryReviewStore()
    const earlier = await otherRow(m, { ai_outcome: "ok", comment: "Earlier text", diff_hash: hashOf(DIFF), rubric_scores: { v: 1, summary: "x" } })
    const id = await seedPending(m, { ai_outcome: "error", ai_call_id: "paid-1", diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ ai_outcome: "reused", comment: "Earlier text", reused_from: earlier, ai_call_id: null })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "Earlier text" }])
  })

  it.each([["stub"], ["limit"]])("%s at another head does not stop the AI at this one", async (outcome) => {
    quiet()
    const m = memoryReviewStore()
    await otherRow(m, { ai_outcome: outcome, ai_call_id: "x", diff_hash: hashOf(DIFF) })
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
  })
})

describe("RL-38 Q4: a failed AI call in this claim and a GitHub limit inside the window", () => {
  it("the attempt is not given back; the AI is called at most MAX_ATTEMPTS times in all", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: timeout })
    f.deps.github.listReviews = async () => {
      throw new GithubRateLimitError(429, 120)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: 1 })
    // The step is above the longest backoff of these claims (20 min), and the whole run stays inside the 6 h window (7 claims * 21 min).
    for (let i = 0; i < 6; i++) {
      m.clock.now += 21 * 60_000
      await runReview(id, f.deps)
    }
    expect(m.clock.now - Date.parse(m.rows.get(id)!.created_at)).toBeLessThan(RATE_LIMIT_REFUND_WINDOW_MS)
    expect(f.ai.mock.calls.length).toBe(MAX_ATTEMPTS)
  })

  it("the lease is not before the end of a pause that is longer than the backoff", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: timeout })
    f.deps.github.listReviews = async () => {
      throw new GithubRateLimitError(429, 3600)
    }
    await runReview(id, f.deps)
    // Claim 1: the backoff is 5 min, the pause is 60 min.
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: 1 })
    expect(Date.parse(m.rows.get(id)!.lease_until!) - m.clock.now).toBeGreaterThanOrEqual(3600 * 1000)
  })

  it("MAX_ATTEMPTS < MAX_CLAIMS: giveUp (rule Q4) never starts in a claim that calls the AI", () => {
    expect(MAX_ATTEMPTS, "Q4 in giveUpSafely relies on MAX_ATTEMPTS < MAX_CLAIMS, see lib/reviews/config.ts").toBeLessThan(MAX_CLAIMS)
  })

  it("without a failed AI call in the claim the attempt is still given back", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new GithubRateLimitError(429, 120)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: 0 })
  })
})

describe("RL-38 S2: after the window a limit inside giveUp closes the row in a finite number of claims", () => {
  const limited = (f: ReturnType<typeof fakeReviewDeps>) => {
    f.deps.github.listReviews = async () => {
      f.calls.listReviews++
      throw new GithubRateLimitError(429, 120)
    }
  }

  it("closed gave_up at MAX_CLAIMS_HARD claims without a GitHub request; logged blind", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
    const f = fakeReviewDeps(m)
    limited(f)
    for (let n = MAX_CLAIMS + 1; n < MAX_CLAIMS_HARD; n++) {
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: n })
      m.clock.now += 121_000
    }
    const listsBefore = f.calls.listReviews
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", ai_outcome: "error", attempts: MAX_CLAIMS_HARD })
    expect(f.calls.approve).toEqual([])
    expect(f.calls.listReviews).toBe(listsBefore + 1)
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id} blind=1`)
  })

  it("attempts = MAX_CLAIMS - 1 after the window: limit, giveUp, limit, lease; then on to the blind close at MAX_CLAIMS_HARD", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
    m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
    const f = fakeReviewDeps(m)
    limited(f)
    // Claim MAX_CLAIMS: the limit in processClaimed -> ordinaryFailure -> giveUp -> the limit again -> a lease, not closed.
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", close_reason: null, attempts: MAX_CLAIMS })
    expect(Date.parse(m.rows.get(id)!.lease_until!)).toBeGreaterThan(m.clock.now)
    expect(f.calls.listReviews).toBeGreaterThanOrEqual(2)
    for (let n = MAX_CLAIMS + 1; n < MAX_CLAIMS_HARD; n++) {
      m.clock.now += 121_000
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: n })
    }
    m.clock.now += 121_000
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", attempts: MAX_CLAIMS_HARD })
    expect(f.calls.approve).toEqual([])
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id} blind=1`)
  })

  it("inside the window the same number of claims does not close the row", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS_HARD - 1 })
    const f = fakeReviewDeps(m)
    limited(f)
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", close_reason: null, attempts: MAX_CLAIMS_HARD - 1 })
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })

  it("a blind close is not logged when the row was reset meanwhile (the write matched nothing)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS_HARD - 1 })
    m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
    const f = fakeReviewDeps(m)
    f.deps.github.listReviews = async () => {
      await regrade(m)
      throw new GithubRateLimitError(429, 120)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending" })
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("blind=1"))
  })

  it("a blind close, then a new grade: our approve on the PR is adopted, done without gave_up", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS_HARD - 1 })
    m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
    const f = fakeReviewDeps(m)
    limited(f)
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up" })
    err.mockClear()
    await regrade(m)
    f.state.reviews = [{ id: 55, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }]
    f.deps.github.listReviews = async () => f.state.reviews
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: null, github_review_id: 55 })
    expect(f.calls.approve).toEqual([])
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })
})

describe("RL-38: giveUp keeps the call id only of an error outcome", () => {
  async function giveUpThenRegrade(seed: Record<string, unknown>) {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1, ...seed })
    const f = fakeReviewDeps(m)
    const getDiff = f.deps.github.getDiff
    f.deps.github.getDiff = async () => {
      throw new Error("boom")
    }
    f.deps.github.approve = async () => {
      throw new Error("github down")
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", ai_outcome: "error" })
    f.deps.github.getDiff = getDiff
    await regrade(m)
    await runReview(id, withWorkingApprove(f))
    return { m, id, f }
  }
  /** The deps of `f` with a working approve (a copy of the github part: `f` itself is not changed). */
  const withWorkingApprove = (f: ReturnType<typeof fakeReviewDeps>): ReviewDeps => {
    const approve: ReviewDeps["github"]["approve"] = async (_repo, _number, commitId, body) => (f.calls.approve.push({ commitId, body }), 4242)
    return { ...f.deps, github: { ...f.deps.github, approve } }
  }

  it("stub then gave_up: the id is dropped, the next grade calls the AI", async () => {
    const { m, id, f } = await giveUpThenRegrade({ ai_outcome: "stub", ai_call_id: "s1", diff_hash: hashOf(DIFF) })
    expect(f.ai).toHaveBeenCalledTimes(1)
    expect(m.rows.get(id)!.status).toBe("done")
  })

  it("error with a paid id then gave_up: the id stays, the next grade does not call the AI", async () => {
    const { m, id, f } = await giveUpThenRegrade({ ai_outcome: "error", ai_call_id: "paid-1", diff_hash: hashOf(DIFF) })
    expect(f.ai).not.toHaveBeenCalled()
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_call_id: "paid-1" })
  })
})

describe("RL-38: the lease of a limit is at least the documented minimum", () => {
  it.each([[0], [1], [null]])("retryAfterSeconds %s: lease_until is at least 60 s ahead", async (wait) => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new GithubRateLimitError(429, wait)
    }
    await runReview(id, f.deps)
    expect(Date.parse(m.rows.get(id)!.lease_until!) - m.clock.now).toBeGreaterThanOrEqual(SECONDARY_LIMIT_MIN_WAIT_SECONDS * 1000)
  })
})
