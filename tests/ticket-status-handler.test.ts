import { afterEach, describe, expect, it, vi } from "vitest"
import { DbError } from "@/lib/tickets/errors"
import { handleTicketStatus, type TicketStatusDeps, type TicketStatusStore } from "@/lib/dashboard/ticket-status-handler"
import { ticketStatusOf, type TicketStatusRun } from "@/lib/dashboard/ticket-status"
import type { TestsResult } from "@/lib/tickets/types"
import type { ReviewCardState } from "@/lib/reviews/screen"

const HEAD = "c".repeat(40)
const baseRun: TicketStatusRun = {
  status: "in_progress",
  pr_number: 4,
  head_sha: HEAD,
  tests_result: null,
  attempts: 0,
  read_at: null,
  branch_pushed_at: null,
  pushed_at: null,
  merged_head_sha: null,
  merged_pr_number: null,
}

/** Any member that is not a read of the narrow store (a write, a reconcile) throws: the handler must never reach it. */
function guarded(read: TicketStatusStore): TicketStatusStore {
  return new Proxy(read, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver)
      throw new Error(`unexpected store call: ${String(prop)}`)
    },
  })
}

function setup(over: { userId?: string | null; run?: TicketStatusRun | null; review?: ReviewCardState | null; findError?: unknown } = {}) {
  const calls = { find: vi.fn(), review: vi.fn() }
  const store = guarded({
    async findTicketRun(userId, code) {
      calls.find(userId, code)
      if (over.findError) throw over.findError
      return over.run === null ? null : { id: "tr-1", run: over.run ?? baseRun }
    },
    async reviewStateForHead(userId, id, sha) {
      calls.review(userId, id, sha)
      return over.review === undefined ? { kind: "none" } : over.review
    },
  })
  const deps: TicketStatusDeps = { getUserId: async () => (over.userId === undefined ? "u-1" : over.userId), store }
  return { calls, deps }
}
const req = (query = "?ticket=SLOT-101") => new Request(`https://x.test/api/ticket-status${query}`)

afterEach(() => vi.restoreAllMocks())

describe("ticket status handler", () => {
  it("no session: 401 and no database read", async () => {
    const { deps, calls } = setup({ userId: null })
    const res = await handleTicketStatus(req(), deps)
    expect(res.status).toBe(401)
    expect(calls.find).not.toHaveBeenCalled()
  })

  it("invalid code: 400 before the database is touched", async () => {
    for (const q of ["", "?ticket=", "?ticket=slot-101", "?ticket=SLOT-101;drop", "?ticket=SLOT-1/../x", "?ticket=SLOT-12345", "?ticket=" + "A".repeat(80)]) {
      const { deps, calls } = setup()
      const res = await handleTicketStatus(req(q), deps)
      expect(res.status, q).toBe(400)
      expect(calls.find).not.toHaveBeenCalled()
    }
  })

  it("someone else's or unknown ticket: 404", async () => {
    const { deps, calls } = setup({ run: null })
    const res = await handleTicketStatus(req("?ticket=SLOT-999"), deps)
    expect(res.status).toBe(404)
    expect(calls.find).toHaveBeenCalledWith("u-1", "SLOT-999")
  })

  it("200 with waiting and fingerprint, no-store", async () => {
    const { deps, calls } = setup({ review: { kind: "pending" } })
    const res = await handleTicketStatus(req(), deps)
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(["awaitingMerge", "fingerprint", "waiting"])
    expect(body).toEqual(ticketStatusOf(baseRun, { kind: "pending" }))
    expect(body.waiting).toBe(true)
    expect(calls.review).toHaveBeenCalledWith("u-1", "tr-1", HEAD)
  })

  it("green current report and no review row yet: waiting true; with a finished row: false", async () => {
    const green = { ...baseRun, tests_result: { version: 1, status: "passed", error_kind: null, block_reason: null, passed: 1, total: 1, head_sha: HEAD, pr_number: 4, ticket: "SLOT-101", run: { id: 1, attempt: 1, url: null, completed_at: "t" }, criteria: [] } satisfies TestsResult }
    const missing = await (await handleTicketStatus(req(), setup({ run: green, review: null }).deps)).json()
    expect(missing.waiting).toBe(true)
    const done = await (await handleTicketStatus(req(), setup({ run: green, review: { kind: "approved", at: "t", detail: null, note: null } }).deps)).json()
    expect(done.waiting).toBe(false)
  })

  it("green and approved, not merged: waiting false, awaitingMerge true; done: both false (also with a finished sprint, the store decides which run)", async () => {
    const green = { ...baseRun, tests_result: { version: 1, status: "passed", error_kind: null, block_reason: null, passed: 1, total: 1, head_sha: HEAD, pr_number: 4, ticket: "SLOT-101", run: { id: 1, attempt: 1, url: null, completed_at: "t" }, criteria: [] } satisfies TestsResult }
    const approved = { kind: "approved", at: "t", detail: null, note: null } as const
    const open = await (await handleTicketStatus(req(), setup({ run: green, review: approved }).deps)).json()
    expect(open).toMatchObject({ waiting: false, awaitingMerge: true })
    const gaveUp = await (await handleTicketStatus(req(), setup({ run: green, review: { kind: "gave-up" } }).deps)).json()
    expect(gaveUp).toMatchObject({ waiting: false, awaitingMerge: true })
    const done = await (await handleTicketStatus(req(), setup({ run: { ...green, status: "done" }, review: approved }).deps)).json()
    expect(done).toMatchObject({ waiting: false, awaitingMerge: false })
    expect(done.fingerprint).not.toBe(open.fingerprint)
  })

  it("done ticket: waiting false, the review is read for its head", async () => {
    const { deps } = setup({ run: { ...baseRun, status: "done" } })
    const body = await (await handleTicketStatus(req(), deps)).json()
    expect(body.waiting).toBe(false)
  })

  it("locked or PR-less ticket: the review is not read", async () => {
    for (const run of [{ ...baseRun, status: "locked" as const, pr_number: null, head_sha: null }, { ...baseRun, pr_number: null, head_sha: null }]) {
      const { deps, calls } = setup({ run })
      const res = await handleTicketStatus(req(), deps)
      expect(res.status).toBe(200)
      expect(calls.review).not.toHaveBeenCalled()
    }
  })

  it("database error: 500 without details, the log has the code and no message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const { deps } = setup({ findError: new DbError("ticket_runs select", "password=hunter2 relation x", "42P01") })
    const res = await handleTicketStatus(req(), deps)
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toMatch(/hunter2|42P01|ticket_runs|relation/)
    const logged = spy.mock.calls.flat().join(" ")
    expect(logged).toContain("42P01")
    expect(logged).not.toContain("hunter2")
  })

  it("rethrows a Next internal signal instead of answering 500 (prerender dynamic usage)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const signal = Object.assign(new Error("Dynamic server usage"), { digest: "DYNAMIC_SERVER_USAGE" })
    const { deps } = setup()
    await expect(handleTicketStatus(req(), { ...deps, getUserId: async () => Promise.reject(signal) })).rejects.toBe(signal)
    expect(spy).not.toHaveBeenCalled()
  })

  it("an error thrown by the session lookup is a 500 too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const { deps } = setup()
    const res = await handleTicketStatus(req(), { ...deps, getUserId: async () => Promise.reject(new Error("boom")) })
    expect(res.status).toBe(500)
  })
})
