import { createHmac } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import { createRatePause, pauseHook, PAUSE_CACHE_MS } from "@/lib/github/rate-pause"
import { createSupabasePauseStore } from "@/lib/github/rate-pause-store"
import { MIN_RATE_LIMIT_SHARE, reconcileAll } from "@/lib/tickets/reconcile-all"
import { handleCron } from "@/lib/tickets/cron"
import { MAX_CLAIMS } from "@/lib/reviews/config"
import { GithubPausedError, GithubRateLimitError } from "@/lib/tickets/errors"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { reconcile } from "@/lib/tickets/reconcile"
import { drainPendingReviews } from "@/lib/reviews/drain"
import { runReview } from "@/lib/reviews/worker"
import { claimRows } from "./stubs/claim-rows"
import { memoryPause } from "./stubs/pause"
import { baseTicket, fakeReviewDeps, HEAD as REVIEW_HEAD, memoryReviewStore, seedPending } from "./stubs/review-world"
import { ev, greenRun, HEAD, openPull, pullPayload, pushPayload, workflowPayload, world, evMirrored } from "./stubs/ticket-world"

afterEach(() => vi.restoreAllMocks())

const T0 = Date.parse("2027-01-11T14:00:00Z")
const httpError = (status: number, headers: Record<string, string> = {}) => Object.assign(new Error("HTTP"), { status, response: { headers } })

describe("pauseHook: the one place that stops GitHub requests", () => {
  const options = { method: "GET", url: "/x" }

  it("not paused: the request goes and its answer comes back", async () => {
    const clock = { now: T0 }
    const p = memoryPause(clock)
    const request = vi.fn(async () => "ok")
    expect(await pauseHook(p.pause)(request, options)).toBe("ok")
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("paused: the request is NOT sent, the error is a rate limit that says how long is left, and the pause is not extended by obeying it", async () => {
    const clock = { now: T0 }
    const p = memoryPause(clock)
    p.state.until = T0 + 90_000
    const request = vi.fn(async () => "ok")
    const error = await pauseHook(p.pause)(request, options).catch((e: unknown) => e)
    expect(request).not.toHaveBeenCalled()
    expect(error).toBeInstanceOf(GithubPausedError)
    expect(error).toBeInstanceOf(GithubRateLimitError)
    expect((error as GithubPausedError).retryAfterSeconds).toBe(90)
    expect(p.state.extended).toEqual([])
  })

  it("after the pause the requests go again", async () => {
    const clock = { now: T0 }
    const p = memoryPause(clock)
    p.state.until = T0 + 90_000
    clock.now = T0 + 90_001
    const request = vi.fn(async () => "ok")
    await pauseHook(p.pause)(request, options)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("a rate limit that comes back from GitHub is saved with its wait and rethrown as it was", async () => {
    const clock = { now: T0 }
    const p = memoryPause(clock)
    const limit = httpError(429, { "retry-after": "120" })
    const error = await pauseHook(p.pause)(async () => { throw limit }, options).catch((e: unknown) => e)
    expect(error).toBe(limit)
    expect(p.state.extended).toEqual([120])
  })

  it("a 403 without limit headers (a permission error) and other failures save nothing", async () => {
    const p = memoryPause({ now: T0 })
    for (const e of [httpError(403), httpError(500), new Error("x")]) await pauseHook(p.pause)(async () => { throw e }, options).catch(() => undefined)
    expect(p.state.extended).toEqual([])
  })

  it("a failed read of the pause goes on with a log (no text of the error); a failed save does not hide the limit", async () => {
    const p = memoryPause({ now: T0 })
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    p.state.failRead = true
    const request = vi.fn(async () => "ok")
    expect(await pauseHook(p.pause)(request, options)).toBe("ok")
    expect(err).toHaveBeenCalledWith("[github-pause] read failed")
    p.state.failRead = false
    p.state.failWrite = true
    const limit = httpError(429)
    expect(await pauseHook(p.pause)(async () => { throw limit }, options).catch((e: unknown) => e)).toBe(limit)
    expect(err).toHaveBeenCalledWith("[github-pause] save failed")
  })

  it("through the real GradeGithub: a paused request surfaces as the same rate limit error (not rewrapped)", async () => {
    const p = memoryPause({ now: T0 })
    p.state.until = T0 + 30_000
    const hook = pauseHook(p.pause)
    const request = vi.fn(async () => ({ data: {} }))
    const gh = createGradeGithub(async () => ({ request: ((route: string, params: Record<string, unknown>) => hook(() => request(), { route, ...params })) }) as never)
    const error = await gh.rateLimit().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GithubPausedError)
    expect(request).not.toHaveBeenCalled()
  })
})

describe("the pause in the database (rpc)", () => {
  it("get: null when not paused, a date when paused; set: sends the wait (rounded up) or null", async () => {
    const rpc = vi.fn(async (name: string) => ({ data: name === "github_rate_pause_get" ? null : "2027-01-11T14:01:00Z", error: null }))
    const store = createSupabasePauseStore(() => ({ rpc }) as never)
    expect(await store.pausedUntil()).toBeNull()
    expect(await store.extend(90.2)).toEqual(new Date("2027-01-11T14:01:00Z"))
    await store.extend(null)
    expect(rpc.mock.calls.map((c) => c.slice(0, 2))).toEqual([["github_rate_pause_get"], ["github_rate_pause_set", { p_seconds: 91 }], ["github_rate_pause_set", { p_seconds: null }]])
  })
  it("lazy: the admin client is not created when the store is built (a route that answers 401 needs no Supabase), and only once", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }))
    const getDb = vi.fn(() => ({ rpc }) as never)
    const store = createSupabasePauseStore(getDb)
    expect(getDb).not.toHaveBeenCalled()
    await store.pausedUntil()
    await store.pausedUntil()
    expect(getDb).toHaveBeenCalledTimes(1)
  })
  it("a database error is thrown with its code only", async () => {
    const store = createSupabasePauseStore(() => ({ rpc: async () => ({ data: null, error: { message: "secret text", code: "42501" } }) }) as never)
    await expect(store.pausedUntil()).rejects.toMatchObject({ what: "rpc github_rate_pause_get", code: "42501" })
  })
})

describe("the cache of the pause on one instance", () => {
  const counted = (clock: { now: number }, until: number | null) => {
    const store = { pausedUntil: vi.fn(async () => (until === null ? null : new Date(until))), extend: vi.fn(async () => new Date(clock.now + 60_000)) }
    return { store, pause: createRatePause(store, () => new Date(clock.now)) }
  }
  it("a repeat read inside the window is not an RPC, also for \"not paused\"; after the window it is read again", async () => {
    const clock = { now: T0 }
    const free = counted(clock, null)
    expect(await free.pause.isPaused()).toBe(false)
    clock.now += PAUSE_CACHE_MS - 1
    expect(await free.pause.isPaused()).toBe(false)
    expect(free.store.pausedUntil).toHaveBeenCalledTimes(1)
    clock.now += 2
    await free.pause.isPaused()
    expect(free.store.pausedUntil).toHaveBeenCalledTimes(2)
    const busy = counted(clock, clock.now + 600_000)
    expect(await busy.pause.isPaused()).toBe(true)
    expect(await busy.pause.remainingSeconds()).toBe(600)
    expect(busy.store.pausedUntil).toHaveBeenCalledTimes(1)
  })
  it("a saved limit updates the cache at once (no stale \"not paused\")", async () => {
    const clock = { now: T0 }
    const c = counted(clock, null)
    expect(await c.pause.isPaused()).toBe(false)
    await c.pause.remember(new GithubRateLimitError(429, 60))
    expect(await c.pause.isPaused()).toBe(true)
    expect(c.store.pausedUntil).toHaveBeenCalledTimes(1)
  })
  it("a failed read is not cached", async () => {
    const clock = { now: T0 }
    const store = { pausedUntil: vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(null), extend: vi.fn() }
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const pause = createRatePause(store, () => new Date(clock.now))
    await pause.isPaused()
    await pause.isPaused()
    expect(store.pausedUntil).toHaveBeenCalledTimes(2)
  })
})

describe("cron: nothing is asked while the pause runs", () => {
  const req = new Request("https://x.test/api/cron/reconcile", { method: "POST", headers: { authorization: "Bearer s" } })
  it("a paused sweep is not even started (no client is made); a free one runs", async () => {
    const sweep = vi.fn(async () => ({ checked: 0, reconciled: 0, skipped: 0, failed: 0 }))
    const tasks: Array<() => Promise<void>> = []
    await handleCron(req, { secret: "s", sweep, defer: (t) => void tasks.push(t), isPaused: async () => true })
    await tasks[0]()
    expect(sweep).not.toHaveBeenCalled()
    await handleCron(req, { secret: "s", sweep, defer: (t) => void tasks.push(t), isPaused: async () => false })
    await tasks[1]()
    expect(sweep).toHaveBeenCalledTimes(1)
  })
})

describe("the sweep", () => {
  async function ready() {
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    return { w, p }
  }
  const noGithubCalls = (w: Awaited<ReturnType<typeof ready>>["w"]) => {
    for (const fn of Object.values(w.gh)) expect(fn).not.toHaveBeenCalled()
  }

  it("during the pause no request to GitHub is made at all (not even the /rate_limit check)", async () => {
    const { w, p } = await ready()
    p.state.until = w.clock.now + 60_000
    expect(await reconcileAll(w.deps)).toEqual({ checked: 0, reconciled: 0, skipped: 0, failed: 0 })
    noGithubCalls(w)
    expect(p.state.extended).toEqual([])
  })

  it("a rate limit on the first /rate_limit check stops the sweep and saves the pause with GitHub's wait", async () => {
    const { w, p } = await ready()
    w.rate.value = new GithubRateLimitError(429, 120)
    const counts = await reconcileAll(w.deps)
    expect(counts.checked).toBe(0)
    expect(p.state.extended).toEqual([120])
    expect(w.gh.listBranches).not.toHaveBeenCalled()
  })

  it("another failure of the first check does not stop the sweep and saves nothing", async () => {
    const { w, p } = await ready()
    w.rate.value = new Error("net")
    const counts = await reconcileAll(w.deps)
    expect(counts.checked).toBe(1)
    expect(p.state.extended).toEqual([])
  })

  it("a rate limit in the middle of the round saves the pause, and the next sweep makes no request", async () => {
    const { w, p } = await ready()
    w.branches.set("slot-101-fix", 1)
    vi.mocked(w.gh.listBranches).mockRejectedValueOnce(new GithubRateLimitError(429, 75))
    const counts = await reconcileAll(w.deps)
    expect(counts.failed).toBe(1)
    expect(p.state.extended).toEqual([75])
    vi.mocked(w.gh.rateLimit).mockClear()
    await reconcileAll(w.deps)
    expect(w.gh.rateLimit).not.toHaveBeenCalled()
  })

  it("a low remainder (less than 20%) skips the sweep but saves NO pause", async () => {
    const { w, p } = await ready()
    w.rate.value = { remaining: 5000 * MIN_RATE_LIMIT_SHARE - 1, limit: 5000 }
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    expect((await reconcileAll(w.deps)).checked).toBe(0)
    expect(p.state.extended).toEqual([])
  })

  it("the pause only goes forward and is capped by the database: a shorter wait does not shorten it", async () => {
    const { w, p } = await ready()
    await p.pause.remember(new GithubRateLimitError(429, 600))
    const until = p.state.until
    await p.pause.remember(new GithubRateLimitError(429, 10))
    expect(p.state.until).toBe(until)
    await p.pause.remember(new GithubRateLimitError(429, 99_999))
    expect(p.state.until).toBe(w.clock.now + 3600_000)
    await p.pause.remember(new GithubRateLimitError(429, null))
    expect(p.state.until).toBe(w.clock.now + 3600_000)
  })
})

describe("the screens: the stored state is shown and GitHub is not asked", () => {
  it("a reconcile of a screen during the pause makes no request, does not use up the throttle, and runs after the pause", async () => {
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    w.branches.set("slot-101-fix", 1)
    p.state.until = w.clock.now + 60_000
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: false })
    for (const fn of Object.values(w.gh)) expect(fn).not.toHaveBeenCalled()
    expect(w.byCode("SLOT-101").branch).toBeNull()
    w.clock.now += 61_000
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(w.byCode("SLOT-101").branch).toBe("slot-101-fix")
  })

  it("a limit caught by a screen's reconcile is saved and goes up as before", async () => {
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    vi.mocked(w.gh.listBranches).mockRejectedValueOnce(new GithubRateLimitError(429, 45))
    await expect(reconcile(w.deps, "u1")).rejects.toBeInstanceOf(GithubRateLimitError)
    expect(p.state.extended).toEqual([45])
  })
})

describe("reviews of Ana", () => {
  it("during the pause a review is not claimed: no attempt is used up, nothing is read; it runs after the pause", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    const p = memoryPause(m.clock)
    f.deps.pause = p.pause
    p.state.until = m.clock.now + 60_000
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ attempts: 0, status: "pending" })
    expect(f.calls.getPull + f.calls.getDiff + f.calls.listReviews + f.calls.approve.length).toBe(0)
    expect(await drainPendingReviews(f.deps)).toBe(0)
    m.clock.now += 61_000
    await runReview(id, f.deps)
    expect(m.rows.get(id)).toMatchObject({ status: "done" })
  })

  it("a pause hit inside a review does not spend the attempt and does not give up, even on the last claim", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    for (let i = 0; i < MAX_CLAIMS - 1; i++) {
      await m.store.claim(id, 180)
      m.clock.now += 181_000
    }
    f.deps.github.getPull = async () => {
      throw new GithubPausedError(120)
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await runReview(id, f.deps) // the 6th claim = MAX_CLAIMS
    expect(m.rows.get(id)).toMatchObject({ status: "pending", attempts: MAX_CLAIMS - 1 })
    expect(m.rows.get(id)?.ai_outcome).not.toBe("error")
    expect(Date.parse(m.rows.get(id)!.lease_until!)).toBe(m.clock.now + 120_000)
  })

  it("a limit hit by a review in the drain is saved; the other pending reviews wait for the pause", async () => {
    const m = memoryReviewStore()
    const a = await seedPending(m)
    m.tickets.set("t2", baseTicket())
    const b = (await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t2", headSha: REVIEW_HEAD, gradeRunId: 901, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "pending" })).id
    const f = fakeReviewDeps(m)
    const p = memoryPause(m.clock)
    f.deps.pause = p.pause
    f.deps.github.getPull = async () => {
      throw new GithubRateLimitError(429, 200)
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await drainPendingReviews(f.deps)
    expect(p.state.extended).toEqual([200])
    const attempts = [a, b].map((id) => m.rows.get(id)!.attempts).sort()
    // RL-25: the limit does not use up an attempt: the one that hit it gets its claim back, the other was not touched.
    expect(attempts).toEqual([0, 0])
  })
})

describe("webhooks during the pause: left to the reconcile, which restores the same state", () => {
  const SECRET = "s"
  const deliver = (w: ReturnType<typeof world>, event: string, payload: Record<string, unknown>, id: string) => {
    const body = JSON.stringify(payload)
    const { rows, methods } = claimRows()
    const store: EventStore = { ...methods, hasLiveRunForRepo: async () => true, findRunsByRepoId: async () => [], getGithubId: async () => 1, markInviteAccepted: async () => undefined }
    const request = new Request("http://localhost/api/github/webhook", {
      method: "POST",
      body,
      headers: { "x-github-event": event, "x-github-delivery": id, "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") },
    })
    return { rows, run: () => handleWebhook(request, { secret: SECRET, store: () => store, tickets: () => w.deps }) }
  }
  const BR = "slot-101-fix"
  const BR2 = "slot-102-free-slots"
  const snap = (w: ReturnType<typeof world>, code: string) => {
    const t = w.byCode(code)
    return {
      status: t.status, pr: t.pr_number, head: t.head_sha, prBranch: t.pr_branch, branch: t.branch, hasBranchAt: t.branch_pushed_at !== null, hasPush: t.pushed_at !== null,
      attempts: t.attempts, tests: t.tests_result ? { status: t.tests_result.status, passed: t.tests_result.passed, pr: t.tests_result.pr_number, head: t.tests_result.head_sha } : null,
      heads: t.branch_heads, feed: w.activity.map((a) => a.kind).sort(),
    }
  }

  type Scenario = { code: string; prepare: (w: ReturnType<typeof world>) => Promise<void>; event: string; action: string | null; payload: Record<string, unknown> }
  const scenarios: Record<string, Scenario> = {
    push: {
      code: "SLOT-101",
      prepare: async (w) => void w.branches.set(BR, 1),
      event: "push", action: null, payload: pushPayload(BR, { after: "a".repeat(40) }),
    },
    pull_request: {
      code: "SLOT-101",
      prepare: async (w) => void w.pulls.set(5, openPull(5, { headRef: BR })),
      event: "pull_request", action: "opened", payload: { action: "opened", ...pullPayload(5, BR, HEAD) },
    },
    workflow_run: {
      code: "SLOT-102",
      prepare: async (w) => {
        w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
        w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
        w.pulls.set(5, openPull(5, { headRef: BR2 }))
        await evMirrored(w, "pull_request", "opened", pullPayload(5, BR2, HEAD))
        greenRun(w, "SLOT-102", HEAD, 700, 5)
      },
      event: "workflow_run", action: "completed", payload: { action: "completed", ...workflowPayload(700, { conclusion: "success", head_branch: BR2 }) },
    },
  }

  async function run(name: string, paused: boolean) {
    const s = scenarios[name]
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    await s.prepare(w)
    for (const fn of Object.values(w.gh)) vi.mocked(fn).mockClear()
    const before = snap(w, s.code)
    if (paused) p.state.until = w.clock.now + 60_000
    const d = deliver(w, s.event, { ...s.payload, action: s.action ?? undefined }, `d-${name}`)
    const res = await d.run()
    expect(res.status).toBe(200)
    expect(d.rows.get(`d-${name}`)?.processed).toBe(true) // the delivery counts as handled
    if (paused) {
      for (const fn of Object.values(w.gh)) expect(fn).not.toHaveBeenCalled()
      expect(snap(w, s.code)).toEqual(before) // nothing was written from the payload
    }
    w.clock.now += 120_000 // the pause is over (and the throttle of the reconcile too)
    await reconcile(w.deps, "u1")
    return snap(w, s.code)
  }

  it.each(Object.keys(scenarios))("%s: after the pause the reconcile gives the same state as the event without a pause", async (name) => {
    const control = await run(name, false)
    const afterPause = await run(name, true)
    expect(afterPause).toEqual(control)
    // and it is a real state, not an empty one
    if (name === "push") expect(afterPause).toMatchObject({ branch: BR, hasBranchAt: true, hasPush: true })
    if (name === "pull_request") expect(afterPause).toMatchObject({ pr: 5, head: HEAD, status: "in_progress" })
    if (name === "workflow_run") expect(afterPause.tests).toMatchObject({ status: "passed", pr: 5, head: HEAD })
  })

  it("member: no GitHub request is involved, so it is handled even during the pause (the invite is accepted at once)", async () => {
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    p.state.until = w.clock.now + 60_000
    const { rows, methods } = claimRows()
    const accepted = vi.fn(async () => undefined)
    const store: EventStore = { ...methods, hasLiveRunForRepo: async () => true, findRunsByRepoId: async () => [{ id: "sr1", user_id: "u1" }], getGithubId: async () => 42, markInviteAccepted: accepted }
    const body = JSON.stringify({ action: "added", member: { id: 42, login: "octo" }, repository: { id: 900, full_name: "org/slotly-octo" } })
    const request = new Request("http://localhost/api/github/webhook", {
      method: "POST",
      body,
      headers: { "x-github-event": "member", "x-github-delivery": "m1", "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") },
    })
    const res = await handleWebhook(request, { secret: SECRET, store: () => store, tickets: () => w.deps })
    expect(res.status).toBe(200)
    expect(accepted).toHaveBeenCalledWith("u1", 900)
    expect(rows.get("m1")?.processed).toBe(true)
    expect(w.activity.map((a) => a.kind)).toContain("joined")
    for (const fn of Object.values(w.gh)) expect(fn).not.toHaveBeenCalled()
  })

  it("a limit hit while a webhook is handled is saved (the delivery fails as before)", async () => {
    const w = world()
    await w.start()
    const p = memoryPause(w.clock)
    w.deps.pause = p.pause
    w.branches.set(BR, 1)
    vi.mocked(w.gh.getBranchSha).mockRejectedValueOnce(new GithubRateLimitError(429, 33))
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(ev(w, "push", null, pushPayload(BR, { after: "a".repeat(40) }))).rejects.toBeInstanceOf(GithubRateLimitError)
    expect(p.state.extended).toEqual([33])
  })
})
