import { afterEach, describe, expect, it, vi } from "vitest"
import type { CallAiResult } from "@/lib/ai/call-ai"
import { CLAIM_BACKOFF_MINUTES, MAX_CLAIMS, RATE_LIMIT_MAX_PAUSE_SECONDS, RATE_LIMIT_REFUND_WINDOW_MS, REVIEW_PIPELINE_LIVE } from "@/lib/reviews/config"
import { createReviewGithub } from "@/lib/reviews/github"
import { createReviewHooks } from "@/lib/reviews/on-grade"
import { retryAfter, runReview } from "@/lib/reviews/worker"
import { GithubPausedError, GithubRateLimitError } from "@/lib/tickets/errors"
import { memoryPause } from "./stubs/pause"
import type { TicketRun } from "@/lib/tickets/types"
import { BOT_ID, fakeReviewDeps, DIFF, hashOf, HEAD, HEAD2, memoryReviewStore, seedPending, testsResult } from "./stubs/review-world"

afterEach(() => vi.restoreAllMocks())
const quiet = () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
}

describe("the pipeline is on", () => {
  it("REVIEW_PIPELINE_LIVE is true", () => expect(REVIEW_PIPELINE_LIVE).toBe(true))
})

describe("worker order: the AI result is written before the next GitHub read", () => {
  it("the update with the decision comes right after the AI call, then bot and listReviews, then the POST", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    const events: string[] = []
    const { update } = m.store
    m.store.update = async (...a) => {
      events.push(`update:${a[2].status ?? a[2].ai_outcome}`)
      return update(...a)
    }
    const bot = f.deps.bot
    f.deps.bot = async () => (events.push("bot"), bot())
    const list = f.deps.github.listReviews
    f.deps.github.listReviews = async (...a) => (events.push("listReviews"), list(...a))
    const approve = f.deps.github.approve
    f.deps.github.approve = async (...a) => (events.push("approve"), approve(...a))
    await runReview(id, f.deps)
    expect(events).toEqual(["update:ok", "bot", "listReviews", "approve", "update:done"])
    expect(f.calls.approve[0].commitId).toBe(HEAD)
  })

  it("a stored github_review_id is not trusted: our approve of this commit is looked up on GitHub", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { github_review_id: 9 })
    const f = fakeReviewDeps(m, { reviews: [{ id: 9, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.listReviews).toBe(1)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 9 })
  })

  it("adopts our own approve of this commit found after the write", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { reviews: [{ id: 31, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 31 })
  })
})

describe("failed claims: pause and giving up", () => {
  it("retryAfter follows the table 5, 10, 20, 40, 80 minutes", () => {
    const now = new Date("2027-01-12T10:00:00Z")
    expect([1, 2, 3, 4, 5].map((n) => (retryAfter(n, now).getTime() - now.getTime()) / 60_000)).toEqual([...CLAIM_BACKOFF_MINUTES])
    expect(MAX_CLAIMS).toBe(6)
  })

  it("every caught failure pushes lease_until by the pause of its claim number, then the 6th gives up without an approve", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new Error("boom")
    }
    for (let n = 1; n <= 5; n++) {
      const start = m.clock.now
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ attempts: n, status: "pending" })
      expect(Date.parse(m.rows.get(id)!.lease_until!) - start).toBe(CLAIM_BACKOFF_MINUTES[n - 1] * 60_000)
      // inside the pause the row is not claimed
      m.clock.now = start + CLAIM_BACKOFF_MINUTES[n - 1] * 60_000 - 1000
      await runReview(id, f.deps)
      expect(m.rows.get(id)!.attempts).toBe(n)
      m.clock.now = start + CLAIM_BACKOFF_MINUTES[n - 1] * 60_000 + 1000
    }
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    f.deps.github.approve = async () => {
      throw new Error("github down")
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ attempts: 6, status: "done", ai_outcome: "error", comment: null, github_review_id: null })
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
  })

  it("at the 6th failed claim one last approve without a text is tried first; if it works the row is done normally, no gave_up", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new Error("boom")
    }
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 4242, ai_outcome: "error" })
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })

  describe("the 6th claim after Ana's text was stored (reused from an earlier push) and the approve failed", () => {
    async function sixth(secondApproveWorks: boolean) {
      const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
      const m = memoryReviewStore()
      const earlier = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD2, gradeRunId: 800, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
      Object.assign(m.rows.get(earlier.id)!, { ai_outcome: "ok", comment: "Earlier text", diff_hash: hashOf(DIFF), rubric_scores: { v: 1, summary: "Earlier." } })
      const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
      const f = fakeReviewDeps(m)
      let n = 0
      const approve = f.deps.github.approve
      f.deps.github.approve = async (...a) => {
        if (++n === 1 || !secondApproveWorks) throw new Error("github down")
        return approve(...a)
      }
      await runReview(id, f.deps)
      return { m, id, err }
    }

    it("the last approve works: done, the outcome reused and the text are kept, the review id is stored", async () => {
      const { m, id, err } = await sixth(true)
      expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "reused", comment: "Earlier text", rubric_scores: { summary: "Earlier." }, github_review_id: 4242 })
      expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
    })

    it("the last approve fails too: done, the outcome reused and the text are kept, gave_up is logged", async () => {
      const { m, id, err } = await sixth(false)
      expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "reused", comment: "Earlier text", rubric_scores: { summary: "Earlier." }, github_review_id: null })
      expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
    })
  })

  it("giveUp is not repeated when it throws on a claim above MAX_CLAIMS", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = fakeReviewDeps(m)
    f.deps.github.approve = async () => {
      throw new Error("down")
    }
    const update = vi.spyOn(m.store, "update").mockRejectedValue(new Error("db"))
    await runReview(id, f.deps)
    expect(update).toHaveBeenCalledTimes(1)
    expect(f.calls.approve).toEqual([])
  })

  it("the last approve adopts our own approve first", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = fakeReviewDeps(m, { reviews: [{ id: 77, state: "APPROVED", commitId: HEAD, authorId: BOT_ID }] })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "done", github_review_id: 77 })
  })

  it("a stale target at the limit: done without an approve and without gave_up", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS }, { headSha: HEAD2 })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(m.rows.get(id)).toMatchObject({ status: "done" })
    expect(err).not.toHaveBeenCalled()
  })

  it("giveUp on a row that a new grade reset changes nothing and logs nothing", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new Error("boom")
    }
    f.deps.github.approve = async () => {
      // a newer grade arrives meanwhile: the row is reset (lease cleared, attempts 0)
      await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: HEAD, gradeRunId: 901, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })
      throw new Error("github down")
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: 0, grade_run_id: 901, ai_outcome: null, lease_token: null })
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })

  it("the write of the AI decision extends the lease", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.callAi = async () => {
      m.clock.now += 120_000
      return { kind: "ok", text: "Nice.", callId: "c1", provider: "anthropic" }
    }
    let leaseAtApprove = ""
    const approve = f.deps.github.approve
    f.deps.github.approve = async (...a) => {
      leaseAtApprove = m.rows.get(id)!.lease_until!
      return approve(...a)
    }
    await runReview(id, f.deps)
    expect(Date.parse(leaseAtApprove)).toBe(m.clock.now + 180_000)
  })

  it("a claim number above MAX_CLAIMS goes straight to the last approve, keeping a finished text of Ana; no AI, no diff", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS, ai_outcome: "ok", comment: "kept" })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "ok", comment: "kept", github_review_id: 4242 })
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
    expect(f.calls.getDiff).toBe(0)
    expect(f.ai).not.toHaveBeenCalled()
  })

  it("a claim above MAX_CLAIMS with a failing approve is given up, the text of Ana kept", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS, ai_outcome: "ok", comment: "kept" })
    const f = fakeReviewDeps(m)
    f.deps.github.approve = async () => {
      throw new Error("down")
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "ok", comment: "kept", github_review_id: null })
    expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
  })
})

describe("approve without Ana's text", () => {
  it.each([
    [{ kind: "limit", reason: "review_limit" }],
    [{ kind: "budget", scope: "user" }],
    [{ kind: "error", code: "timeout" }],
    [{ kind: "too_large" }],
    [{ kind: "ok", text: "x", callId: "c", provider: "stub" }],
  ] as const)("%j: the approve has no body", async (ai) => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai })
    await runReview(id, f.deps)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
  })

  it("the GitHub call leaves the body field out when there is none", async () => {
    const params: Record<string, unknown>[] = []
    const gh = createReviewGithub(async () => ({ request: async (_r: string, p: Record<string, unknown>) => (params.push(p), { data: { id: 1 } }) }) as never)
    await gh.approve({ owner: "o", name: "r" }, 5, HEAD, null)
    await gh.approve({ owner: "o", name: "r" }, 5, HEAD, "")
    expect(params.every((p) => !("body" in p))).toBe(true)
    expect(params[0]).toMatchObject({ event: "APPROVE", commit_id: HEAD })
  })

  it("the sixth review of a ticket run: the AI limit answers, the learner is approved without Ana", async () => {
    const m = memoryReviewStore()
    m.tickets.set("t1", { id: "t1", userId: "u1", code: "SLOT-101", sprintRunId: "sr1", status: "in_review", prNumber: 5, headSha: HEAD, testsResult: testsResult(), repo: "org/repo", repoId: 1 })
    let calls = 0
    const f = fakeReviewDeps(m)
    f.deps.callAi = async (): Promise<CallAiResult> =>
      ++calls <= 5 ? { kind: "ok", text: "Nice.", callId: `c${calls}`, provider: "anthropic" } : { kind: "limit", reason: "review_limit" }
    const diffs = ["a", "b", "c", "d", "e", "f"]
    let last = ""
    for (const [i, d] of diffs.entries()) {
      const sha = i === 5 ? HEAD2 : HEAD
      m.rows.clear()
      m.tickets.set("t1", { ...m.tickets.get("t1")!, headSha: sha, testsResult: testsResult({ head_sha: sha }) })
      f.state.pull = { ...f.state.pull!, headSha: sha }
      const row = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: sha, gradeRunId: 900 + i, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })
      m.tickets.set("t1", { ...m.tickets.get("t1")!, testsResult: testsResult({ head_sha: sha, run: { id: 900 + i, attempt: 1, url: null, completed_at: "x" } }) })
      f.state.diff = d
      await runReview(row.id, f.deps)
      last = row.id
    }
    expect(m.rows.get(last)).toMatchObject({ ai_outcome: "limit", comment: null, status: "done" })
    expect(f.calls.approve.at(-1)).toEqual({ commitId: HEAD2, body: null })
  })

  it("a code_review ticket (SLOT-202) is done at once: no schedule, and the worker does not approve it", async () => {
    const m = memoryReviewStore()
    const schedule = vi.fn()
    const hooks = createReviewHooks({ store: m.store, schedule })
    await hooks.onGradeCounted({ ticket: { id: "t1", type: "code_review" }, userId: "u1", result: testsResult({ ticket: "SLOT-202" }) })
    expect(schedule).not.toHaveBeenCalled()
    const row = [...m.rows.values()][0]
    expect(row).toMatchObject({ status: "done", verdict: "approve" })
    m.tickets.set("t1", { id: "t1", userId: "u1", code: "SLOT-202", sprintRunId: "sr1", status: "in_review", prNumber: 5, headSha: HEAD, testsResult: testsResult(), repo: "org/repo", repoId: 1 })
    const f = fakeReviewDeps(m)
    await runReview(row.id, f.deps)
    expect(f.calls.approve).toEqual([])
    expect(f.calls.getPull).toBe(0)
  })
})

describe("reconcile: a cheap select before the upsert", () => {
  const ticket = (run: { id: number; attempt: number }): TicketRun =>
    ({ id: "t1", user_id: "u1", type: "feature", status: "in_review", pr_number: 5, head_sha: HEAD, tests_result: testsResult({ run: { ...run, url: null, completed_at: "x" } }) }) as unknown as TicketRun

  it("calls the RPC only when there is no record or its grade pair is older", async () => {
    const m = memoryReviewStore()
    const upsert = vi.spyOn(m.store, "upsertForGrade")
    const find = vi.spyOn(m.store, "findForHead")
    const hooks = createReviewHooks({ store: m.store })
    await hooks.ensureForTicket(ticket({ id: 900, attempt: 1 }))
    expect(upsert).toHaveBeenCalledTimes(1)
    await hooks.ensureForTicket(ticket({ id: 900, attempt: 1 }))
    await hooks.ensureForTicket(ticket({ id: 899, attempt: 3 }))
    expect(upsert).toHaveBeenCalledTimes(1)
    expect(find).toHaveBeenCalledTimes(3)
    await hooks.ensureForTicket(ticket({ id: 900, attempt: 2 }))
    expect(upsert).toHaveBeenCalledTimes(2)
    await hooks.ensureForTicket(ticket({ id: 901, attempt: 1 }))
    expect(upsert).toHaveBeenCalledTimes(3)
  })

  it("a failing select does not stop the record", async () => {
    quiet()
    const m = memoryReviewStore()
    vi.spyOn(m.store, "findForHead").mockRejectedValue(new Error("db"))
    const hooks = createReviewHooks({ store: m.store })
    await hooks.ensureForTicket(ticket({ id: 900, attempt: 1 }))
    expect(m.rows.size).toBe(1)
  })
})

describe("RL-25: the GitHub rate limit and the paid answer of Ana", () => {
  const limitKinds: [string, () => Error][] = [
    ["an obeyed pause", () => new GithubPausedError(120)],
    ["a real rate limit", () => new GithubRateLimitError(429, 120)],
  ]

  it("a pause on listReviews after the AI call: the answer is stored, the next claim after the pause calls the AI no more, the text of Ana stays", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    const list = f.deps.github.listReviews
    let first = true
    f.deps.github.listReviews = async (...a) => {
      if (first) {
        first = false
        throw new GithubPausedError(120)
      }
      return list(...a)
    }
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", ai_outcome: "ok", comment: "Nice work.", attempts: 0 })
    m.clock.now += 121_000
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "Nice work." }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "ok", comment: "Nice work.", github_review_id: 4242 })
  })

  it("a pause between the AI call and the approve POST: one paid call in all, the text goes into the approve after the pause", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    const approve = f.deps.github.approve
    let first = true
    f.deps.github.approve = async (...a) => {
      if (first) {
        first = false
        throw new GithubPausedError(120)
      }
      return approve(...a)
    }
    await runReview(id, f.deps)
    m.clock.now += 121_000
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: "Nice work." }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", comment: "Nice work." })
  })

  it("a paid answer that could not be parsed (error with a call id) is not paid for again for the same diff", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { ai_outcome: "error", ai_call_id: "call-0", diff_hash: hashOf(DIFF), comment: null })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "error" })
  })

  it.each(limitKinds)("%s on the LAST claim (MAX_CLAIMS): the attempt is given back, the lease is until the end of the pause, no giveUp", async (_name, make) => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw make()
    }
    await runReview(id, f.deps)
    const row = m.rows.get(id)!
    expect(row).toMatchObject({ status: "pending", attempts: MAX_CLAIMS - 1, close_reason: null })
    expect(Date.parse(row.lease_until!)).toBe(m.clock.now + 120_000)
    expect(f.calls.approve).toEqual([])
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })

  it.each(limitKinds)("%s inside the giveUp of a claim above MAX_CLAIMS: not a failure, the row is not given up", async (_name, make) => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS })
    const f = fakeReviewDeps(m)
    f.deps.github.listReviews = async () => {
      throw make()
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: MAX_CLAIMS, close_reason: null })
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining("gave_up"))
  })

  it("a paid but cut answer (max_tokens, with its call id) and a pause on listReviews: one paid call in all, also after the pause (the attempt is not given back: the AI failed in this claim)", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m, { ai: { kind: "error", code: "max_tokens", callId: "call-9" } })
    const list = f.deps.github.listReviews
    let first = true
    f.deps.github.listReviews = async (...a) => {
      if (first) {
        first = false
        throw new GithubPausedError(120)
      }
      return list(...a)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", ai_outcome: "error", ai_call_id: "call-9", attempts: 1 })
    // An ordinary failure: the backoff of the first claim (5 minutes), not the pause.
    m.clock.now += 301_000
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
    expect(f.calls.approve).toEqual([{ commitId: HEAD, body: null }])
    expect(m.rows.get(id)).toMatchObject({ status: "done", ai_outcome: "error" })
  })

  it("an unpaid error (no call id) is tried again by the next claim", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { ai_outcome: "error", ai_call_id: null, diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalledTimes(1)
  })

  it("the lease of a limit that states a long wait is capped at one hour; a log line with the review id and no text is written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.github.getDiff = async () => {
      throw new GithubRateLimitError(429, 86_400)
    }
    await runReview(id, f.deps)
    expect(Date.parse(m.rows.get(id)!.lease_until!)).toBe(m.clock.now + RATE_LIMIT_MAX_PAUSE_SECONDS * 1000)
    expect(warn).toHaveBeenCalledWith(`[reviews] rate_limited_refund review=${id} wait_s=${RATE_LIMIT_MAX_PAUSE_SECONDS}`)
  })

  describe("the wait is bounded by RATE_LIMIT_REFUND_WINDOW_MS from the creation of the row", () => {
    const limited = (f: ReturnType<typeof fakeReviewDeps>) => {
      f.deps.github.getDiff = async () => {
        throw new GithubRateLimitError(429, 120)
      }
    }

    it("inside the window on the last claim: the attempt is given back", async () => {
      quiet()
      const m = memoryReviewStore()
      const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
      m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS - 1000
      const f = fakeReviewDeps(m)
      limited(f)
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: MAX_CLAIMS - 1, close_reason: null })
    })

    it("after the window the limit uses an attempt as any failure: backoff on a middle claim", async () => {
      quiet()
      const m = memoryReviewStore()
      const id = await seedPending(m, { attempts: 1 })
      m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
      const f = fakeReviewDeps(m)
      limited(f)
      await runReview(id, f.deps)
      const row = m.rows.get(id)!
      expect(row).toMatchObject({ status: "pending", attempts: 2 })
      expect(Date.parse(row.lease_until!)).toBe(m.clock.now + CLAIM_BACKOFF_MINUTES[1] * 60_000)
    })

    it("after the window on the last claim: the ordinary giveUp (the last approve is tried, then gave_up)", async () => {
      const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
      vi.spyOn(console, "warn").mockImplementation(() => undefined)
      const m = memoryReviewStore()
      const id = await seedPending(m, { attempts: MAX_CLAIMS - 1 })
      m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
      const f = fakeReviewDeps(m)
      limited(f)
      f.deps.github.approve = async () => {
        throw new Error("github down")
      }
      await runReview(id, f.deps)
      expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "gave_up", attempts: MAX_CLAIMS })
      expect(err).toHaveBeenCalledWith(`[reviews] gave_up review=${id}`)
    })

    it("after the window the limit inside giveUp only waits out the pause (no loop, no refund, not given up)", async () => {
      quiet()
      const m = memoryReviewStore()
      const id = await seedPending(m, { attempts: MAX_CLAIMS })
      m.clock.now += RATE_LIMIT_REFUND_WINDOW_MS + 1000
      const f = fakeReviewDeps(m)
      f.deps.github.listReviews = async () => {
        throw new GithubRateLimitError(429, 120)
      }
      await runReview(id, f.deps)
      const row = m.rows.get(id)!
      expect(row).toMatchObject({ status: "pending", attempts: MAX_CLAIMS + 1, close_reason: null })
      expect(Date.parse(row.lease_until!)).toBe(m.clock.now + 120_000)
    })
  })

  it("a limit from the approve POST on the last claim after the decision was written: the attempt is given back, the text stays", async () => {
    quiet()
    const m = memoryReviewStore()
    const id = await seedPending(m, { attempts: MAX_CLAIMS - 1, ai_outcome: "ok", comment: "kept", diff_hash: hashOf(DIFF) })
    const f = fakeReviewDeps(m)
    f.deps.github.approve = async () => {
      throw new GithubRateLimitError(429, 120)
    }
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: MAX_CLAIMS - 1, ai_outcome: "ok", comment: "kept", close_reason: null })
  })

  it("a real rate limit is saved as a pause; an obeyed one is not saved again", async () => {
    quiet()
    const m = memoryReviewStore()
    const p = memoryPause(m.clock)
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    f.deps.pause = p.pause
    f.deps.github.getDiff = async () => {
      throw new GithubRateLimitError(429, 120)
    }
    await runReview(id, f.deps)
    expect(p.state.extended).toEqual([120])
  })
})
