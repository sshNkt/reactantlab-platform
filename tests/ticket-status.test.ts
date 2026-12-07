import { describe, expect, it } from "vitest"
import { fingerprintOf, isAwaitingMerge, isWaiting, parseTicketStatus, ticketStatusOf, type TicketStatusRun } from "@/lib/dashboard/ticket-status"
import { CHECK_DEBOUNCE_MS, POLL_INTERVAL_MS, POLL_MAX_MS, pollDecision, pollModeOf, reconcileDueIn, shouldCheckNow, shouldRefresh } from "@/lib/dashboard/poll-plan"
import type { ReviewCardState } from "@/lib/reviews/screen"
import type { TestsResult } from "@/lib/tickets/types"

const NEW = "b".repeat(40)
const OLD = "a".repeat(40)
const none: ReviewCardState = { kind: "none" }
const pending: ReviewCardState = { kind: "pending" }

const report = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1,
  status: "passed",
  error_kind: null,
  block_reason: null,
  passed: 3,
  total: 3,
  head_sha: NEW,
  pr_number: 7,
  ticket: "SLOT-101",
  run: { id: 11, attempt: 1, url: null, completed_at: "2026-11-27T10:00:00Z" },
  criteria: [],
  ...over,
})

const run = (over: Partial<TicketStatusRun> = {}): TicketStatusRun => ({
  status: "in_progress",
  pr_number: 7,
  head_sha: NEW,
  tests_result: null,
  attempts: 0,
  read_at: "2026-11-27T09:00:00Z",
  branch_pushed_at: "2026-11-27T09:10:00Z",
  pushed_at: "2026-11-27T09:20:00Z",
  merged_head_sha: null,
  merged_pr_number: null,
  ...over,
})

describe("isWaiting", () => {
  it("no PR (even after a push): not waiting", () => {
    expect(isWaiting(run({ pr_number: null, head_sha: null }), none)).toBe(false)
  })
  it("PR without a run yet (not run yet): waiting", () => {
    expect(isWaiting(run(), none)).toBe(true)
  })
  it("a report of an older commit after a new push: waiting", () => {
    expect(isWaiting(run({ tests_result: report({ head_sha: OLD }) }), none)).toBe(true)
  })
  it("a report of another PR: waiting", () => {
    expect(isWaiting(run({ tests_result: report({ pr_number: 3 }) }), none)).toBe(true)
  })
  it("failed report on the current head: not waiting", () => {
    expect(isWaiting(run({ tests_result: report({ status: "failed" }) }), none)).toBe(false)
  })
  it("error report and a hard block: not waiting", () => {
    expect(isWaiting(run({ tests_result: report({ status: "error" }) }), none)).toBe(false)
    expect(isWaiting(run({ tests_result: report({ block_reason: "tests_or_ci_modified" }) }), { kind: "blocked", at: "t", reason: "tests_or_ci_modified" })).toBe(false)
  })
  it("green and Ana is reviewing: waiting", () => {
    expect(isWaiting(run({ tests_result: report() }), pending)).toBe(true)
  })
  it("green and the review is finished, gave up or absent: not waiting", () => {
    const r = run({ tests_result: report() })
    expect(isWaiting(r, { kind: "approved", at: "t", detail: null, note: null })).toBe(false)
    expect(isWaiting(r, { kind: "gave-up" })).toBe(false)
    expect(isWaiting(r, none)).toBe(false)
  })
  it("green current report and no review row yet (written by a later call): waiting; red or done: not", () => {
    const green = run({ tests_result: report() })
    expect(isWaiting(green, none, false)).toBe(true)
    expect(isWaiting(green, none, true)).toBe(false)
    expect(isWaiting(run({ tests_result: report({ status: "failed" }) }), none, false)).toBe(false)
    expect(isWaiting(run({ tests_result: report({ head_sha: OLD }), status: "done" }), none, false)).toBe(false)
  })
  it("a pending review does not matter while the tests are red", () => {
    expect(isWaiting(run({ tests_result: report({ status: "failed" }) }), pending)).toBe(false)
  })
  it("done and locked: never waiting", () => {
    expect(isWaiting(run({ status: "done", tests_result: report() }), pending)).toBe(false)
    expect(isWaiting(run({ status: "done" }), none)).toBe(false)
    expect(isWaiting(run({ status: "locked", pr_number: null, head_sha: null }), none)).toBe(false)
  })
  it("merged without passing tests and no new PR: not waiting", () => {
    expect(isWaiting(run({ pr_number: null, head_sha: null, merged_head_sha: OLD, merged_pr_number: 5 }), none)).toBe(false)
  })
})

describe("isAwaitingMerge (RL-55)", () => {
  const green = () => run({ tests_result: report() })
  it("green report on the head, approved or not reviewed or gave up: awaiting the merge", () => {
    expect(isAwaitingMerge(green())).toBe(true)
    expect(isWaiting(green(), { kind: "approved", at: "t", detail: null, note: null })).toBe(false)
  })
  it("done and locked: not awaiting", () => {
    expect(isAwaitingMerge(run({ status: "done", tests_result: report() }))).toBe(false)
    expect(isAwaitingMerge(run({ status: "locked", pr_number: null, head_sha: null }))).toBe(false)
  })
  it("no PR, no report, a report of an older commit, red or blocked report: not awaiting", () => {
    expect(isAwaitingMerge(run({ pr_number: null, head_sha: null, tests_result: report() }))).toBe(false)
    expect(isAwaitingMerge(run())).toBe(false)
    expect(isAwaitingMerge(run({ tests_result: report({ head_sha: OLD }) }))).toBe(false)
    expect(isAwaitingMerge(run({ tests_result: report({ status: "failed" }) }))).toBe(false)
    expect(isAwaitingMerge(run({ tests_result: report({ block_reason: "tests_or_ci_modified" }) }))).toBe(false)
  })
  it("merged without passing tests (PR unlinked) or this very head already merged but not done: not awaiting", () => {
    expect(isAwaitingMerge(run({ pr_number: null, head_sha: null, merged_head_sha: OLD, merged_pr_number: 5 }))).toBe(false)
    expect(isAwaitingMerge(run({ tests_result: report(), merged_head_sha: NEW, merged_pr_number: 7 }))).toBe(false)
  })
  it("the status carries the flag, and the fingerprint changes when the ticket becomes done", () => {
    const open = ticketStatusOf(green(), none)
    const done = ticketStatusOf(run({ status: "done", tests_result: report() }), none)
    expect(open.awaitingMerge).toBe(true)
    expect(done.awaitingMerge).toBe(false)
    expect(done.fingerprint).not.toBe(open.fingerprint)
    expect(shouldRefresh(open.fingerprint, done.fingerprint)).toBe(true)
    expect(shouldRefresh(open.fingerprint, open.fingerprint)).toBe(false)
  })
  it("parseTicketStatus requires the flag", () => {
    expect(parseTicketStatus({ waiting: false, awaitingMerge: true, fingerprint: "x" })).toEqual({ waiting: false, awaitingMerge: true, fingerprint: "x" })
    expect(parseTicketStatus({ waiting: false, fingerprint: "x" })).toBeNull()
    expect(parseTicketStatus({ waiting: false, awaitingMerge: "yes", fingerprint: "x" })).toBeNull()
  })
})

describe("poll mode (RL-55)", () => {
  it("a result wins over a merge; merge; none", () => {
    expect(pollModeOf({ waiting: true, awaitingMerge: true })).toBe("result")
    expect(pollModeOf({ waiting: false, awaitingMerge: true })).toBe("merge")
    expect(pollModeOf({ waiting: false, awaitingMerge: false })).toBe("none")
  })
  it("merge mode never reconciles with GitHub, result mode does", () => {
    const due = { visible: true, elapsedMs: 200_000, sinceLastMs: 200_000 }
    expect(reconcileDueIn("merge", due)).toBe(false)
    expect(reconcileDueIn("none", due)).toBe(false)
    expect(reconcileDueIn("result", due)).toBe(true)
  })
  it("merge mode stops at POLL_MAX_MS and pauses on a hidden tab", () => {
    expect(pollDecision({ visible: true, waiting: true, elapsedMs: POLL_MAX_MS - 1 })).toBe("poll")
    expect(pollDecision({ visible: true, waiting: true, elapsedMs: POLL_MAX_MS })).toBe("stop")
    expect(pollDecision({ visible: false, waiting: true, elapsedMs: 1000 })).toBe("pause")
  })
})

describe("fingerprint", () => {
  const base = run({ tests_result: report() })
  const fp = (r: TicketStatusRun, review: ReviewCardState = none) => fingerprintOf(r, review)

  it("is stable for the same state and does not depend on read_at", () => {
    expect(fp(base)).toBe(fp({ ...base }))
    expect(fp({ ...base, read_at: null })).toBe(fp(base))
  })
  it("changes with a new head sha, a new run, a new status or totals", () => {
    const seen = new Set([
      fp(base),
      fp({ ...base, head_sha: OLD, tests_result: report({ head_sha: OLD }) }),
      fp({ ...base, tests_result: report({ run: { id: 12, attempt: 1, url: null, completed_at: "t" } }) }),
      fp({ ...base, tests_result: report({ run: { id: 11, attempt: 2, url: null, completed_at: "t" } }) }),
      fp({ ...base, tests_result: report({ status: "failed" }) }),
      fp({ ...base, tests_result: report({ passed: 2 }) }),
      fp({ ...base, tests_result: null }),
    ])
    expect(seen.size).toBe(7)
  })
  it("changes with ticket status, PR, attempts and steps", () => {
    const seen = new Set([fp(base), fp({ ...base, status: "in_review" }), fp({ ...base, status: "done" }), fp({ ...base, pr_number: null, head_sha: null }), fp({ ...base, attempts: 2 }), fp({ ...base, pushed_at: null })])
    expect(seen.size).toBe(6)
  })
  it("changes with the review card", () => {
    const seen = new Set([fp(base, none), fp(base, pending), fp(base, { kind: "gave-up" }), fp(base, { kind: "approved", at: "t1", detail: null, note: null }), fp(base, { kind: "approved", at: "t2", detail: null, note: null })])
    expect(seen.size).toBe(5)
  })
  it("ignores the report of an older commit (not shown on the page)", () => {
    const stale = run({ tests_result: report({ head_sha: OLD }) })
    expect(fp(stale)).toBe(fp({ ...stale, tests_result: null }))
  })
  it("is compact and carries no review text", () => {
    expect(fp(base, { kind: "approved", at: "t", detail: { summary: "SECRET", remarks: [], rubrics: [] }, note: null })).not.toContain("SECRET")
    expect(fp(base).length).toBeLessThan(200)
  })
  it("ticketStatusOf combines both", () => {
    expect(ticketStatusOf(run(), none)).toEqual({ waiting: true, awaitingMerge: false, fingerprint: fp(run()) })
  })
})

describe("parseTicketStatus", () => {
  it("accepts the documented shape only", () => {
    expect(parseTicketStatus({ waiting: true, awaitingMerge: false, fingerprint: "x" })).toEqual({ waiting: true, awaitingMerge: false, fingerprint: "x" })
    for (const bad of [null, "x", {}, { waiting: "yes", awaitingMerge: false, fingerprint: "x" }, { waiting: true, awaitingMerge: false }, { waiting: true, awaitingMerge: false, fingerprint: "" }, { waiting: true, awaitingMerge: false, fingerprint: "x".repeat(400) }]) {
      expect(parseTicketStatus(bad)).toBeNull()
    }
  })
})

describe("pollDecision", () => {
  it("polls while visible, waiting and within 15 minutes", () => {
    expect(pollDecision({ visible: true, waiting: true, elapsedMs: 0 })).toBe("poll")
    expect(pollDecision({ visible: true, waiting: true, elapsedMs: POLL_MAX_MS - 1 })).toBe("poll")
  })
  it("stops when nothing is awaited or the time is used up", () => {
    expect(pollDecision({ visible: true, waiting: false, elapsedMs: 0 })).toBe("stop")
    expect(pollDecision({ visible: true, waiting: true, elapsedMs: POLL_MAX_MS })).toBe("stop")
    expect(pollDecision({ visible: false, waiting: true, elapsedMs: POLL_MAX_MS })).toBe("stop")
  })
  it("pauses in a background tab", () => {
    expect(pollDecision({ visible: false, waiting: true, elapsedMs: 1000 })).toBe("pause")
    expect(pollDecision({ visible: false, waiting: false, elapsedMs: 0 })).toBe("stop")
  })
  it("constants: 7 s and 15 minutes", () => {
    expect(POLL_INTERVAL_MS).toBe(7000)
    expect(POLL_MAX_MS).toBe(900_000)
  })
})

describe("shouldCheckNow (focus and visibilitychange)", () => {
  it("checks the first time and after the debounce", () => {
    expect(shouldCheckNow({ inFlight: false, lastCheckAt: null, now: 5000 })).toBe(true)
    expect(shouldCheckNow({ inFlight: false, lastCheckAt: 5000, now: 5000 + CHECK_DEBOUNCE_MS })).toBe(true)
  })
  it("focus right after visibilitychange is one check", () => {
    expect(shouldCheckNow({ inFlight: false, lastCheckAt: 5000, now: 5010 })).toBe(false)
  })
  it("never while a request is in flight", () => {
    expect(shouldCheckNow({ inFlight: true, lastCheckAt: null, now: 5000 })).toBe(false)
    expect(shouldCheckNow({ inFlight: true, lastCheckAt: 1000, now: 9000 })).toBe(false)
  })
})
