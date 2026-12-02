import { describe, expect, it, vi } from "vitest"
import { handleCron, secretMatches } from "@/lib/tickets/cron"
import { safeDetail as logDetail } from "@/lib/tickets/errors"
import { DbError, GithubRateLimitError, ReportInvalidError, errorCode, errorLine, logErrorDetailed } from "@/lib/tickets/errors"
import { reconcile } from "@/lib/tickets/reconcile"
import { unlinkAndRebind } from "@/lib/tickets/link"
import { reconcileAll } from "@/lib/tickets/reconcile-all"
import { HEAD, openPull, world } from "./stubs/ticket-world"

const SECRET = "s3cret-value-for-tests"
const req = (auth?: string) => new Request("https://x.test/api/cron/reconcile", { method: "POST", headers: auth === undefined ? {} : { authorization: auth } })
const counts = { checked: 2, reconciled: 1, skipped: 1, failed: 0 }

const setup = () => {
  const deferred: Array<() => Promise<void>> = []
  return { deferred, defer: (task: () => Promise<void>) => void deferred.push(task) }
}

describe("cron route handler", () => {
  it("without CRON_SECRET in the environment: 503 and no sweep", async () => {
    const sweep = vi.fn(async () => counts)
    const d = setup()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    for (const secret of [undefined, ""]) {
      const res = await handleCron(req(`Bearer ${SECRET}`), { secret, sweep, defer: d.defer })
      expect(res.status).toBe(503)
    }
    expect(d.deferred).toHaveLength(0)
    expect(sweep).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it.each([[undefined], [""], ["Bearer "], ["Bearer wrong"], [`Bearer ${SECRET}x`], [`Bearer ${SECRET.slice(1)}`], [SECRET], [`Basic ${SECRET}`]])("header %j: 401, nothing deferred, no details", async (header) => {
    const sweep = vi.fn(async () => counts)
    const d = setup()
    const res = await handleCron(req(header), { secret: SECRET, sweep, defer: d.defer })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: "unauthorized" })
    expect(d.deferred).toHaveLength(0)
    expect(sweep).not.toHaveBeenCalled()
  })

  it("the right Bearer answers 202 at once and the sweep runs only when the deferred task runs; counters go to one log line", async () => {
    const sweep = vi.fn(async () => counts)
    const d = setup()
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const res = await handleCron(req(`Bearer ${SECRET}`), { secret: SECRET, sweep, defer: d.defer })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: true })
    expect(sweep).not.toHaveBeenCalled()
    await d.deferred[0]()
    expect(sweep).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith("[cron] sweep checked=2 reconciled=1 skipped=1 failed=0")
    info.mockRestore()
  })

  it("a failed sweep is logged by code only (no message), and does not throw", async () => {
    const d = setup()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const res = await handleCron(req(`Bearer ${SECRET}`), { secret: SECRET, sweep: async () => { throw new Error("db down\nsecret detail") }, defer: d.defer })
    expect(res.status).toBe(202)
    await expect(d.deferred[0]()).resolves.toBeUndefined()
    expect(spy).toHaveBeenCalledWith("[tickets] cron sweep failed unknown")
    spy.mockRestore()
  })

  it("secretMatches compares equal strings only", () => {
    expect(secretMatches(SECRET, SECRET)).toBe(true)
    expect(secretMatches("a", SECRET)).toBe(false)
    expect(secretMatches(null, SECRET)).toBe(false)
  })
})

/** Two users, each with a run and a ticket in work. */
async function twoRuns() {
  const w = world({ runs: [{ id: "sr1", user_id: "u1" }, { id: "sr2", user_id: "u2", repo: "org/other", repo_id: 901 }] })
  await w.start()
  await w.deps.store.insertTicketRuns([{ user_id: "u2", sprint_run_id: "sr2", ticket_id: "t101", status: "open", started_at: null }])
  return w
}

describe("reconcileAll", () => {
  it("checks every active run and counts the outcomes", async () => {
    const w = await twoRuns()
    const res = await reconcileAll(w.deps)
    expect(res).toEqual({ checked: 2, reconciled: 2, skipped: 0, failed: 0 })
    // the 60 s throttle of reconcile still holds: a second sweep at once skips both
    expect(await reconcileAll(w.deps)).toEqual({ checked: 2, reconciled: 0, skipped: 2, failed: 0 })
  })

  it("an error in one run is logged and the others go on", async () => {
    const w = await twoRuns()
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(w.store, "getSprintRun").mockRejectedValueOnce(new Error("db down"))
    const res = await reconcileAll(w.deps)
    expect(res).toEqual({ checked: 2, reconciled: 1, skipped: 0, failed: 1 })
    spy.mockRestore()
  })

  it("stops starting new runs when the time budget is spent", async () => {
    const w = await twoRuns()
    // every run takes 30 s of the fake clock
    w.gh.listRecentPulls = vi.fn(async () => {
      w.clock.now += 30_000
      return [openPull(1, { headSha: HEAD })]
    })
    const res = await reconcileAll(w.deps, { budgetMs: 45_000 })
    expect(res.checked).toBe(2)
    const w2 = await twoRuns()
    w2.gh.listRecentPulls = vi.fn(async () => {
      w2.clock.now += 50_000
      return []
    })
    const res2 = await reconcileAll(w2.deps, { budgetMs: 45_000 })
    expect(res2.checked).toBe(1)
    // the one left waits for the next sweep and is first in the queue
    expect((await w2.store.listActiveSprintRuns(5))[0].id).toBe("sr2")
  })

  it("respects the limit", async () => {
    const w = await twoRuns()
    expect((await reconcileAll(w.deps, { limit: 1 })).checked).toBe(1)
  })

  it("a run with nothing to check still goes to the end of the queue", async () => {
    const w = await twoRuns()
    for (const t of w.ticketRuns.values()) if (t.sprint_run_id === "sr1") t.status = "locked"
    await reconcileAll(w.deps, { limit: 1 })
    expect((await w.store.listActiveSprintRuns(5)).map((r) => r.id)).toEqual(["sr2", "sr1"])
  })
})

describe("reconcileAll: GitHub rate limit", () => {
  it("is skipped with one log line when less than 20% of the limit is left, and reads no run", async () => {
    const w = await twoRuns()
    w.rate.value = { remaining: 900, limit: 5000 }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    expect(await reconcileAll(w.deps)).toEqual({ checked: 0, reconciled: 0, skipped: 0, failed: 0 })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(w.gh.listRecentPulls).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it("goes on at the threshold and when the limit cannot be read", async () => {
    const w = await twoRuns()
    w.rate.value = { remaining: 1000, limit: 5000 }
    expect((await reconcileAll(w.deps)).checked).toBe(2)
    const w2 = await twoRuns()
    w2.rate.value = new Error("HTTP 403")
    expect((await reconcileAll(w2.deps)).checked).toBe(2)
  })
})

describe("reconcileAll: the GitHub limit hit in the middle of a round", () => {
  const limited = (status: number) => new GithubRateLimitError(status, 42)

  it.each([403, 429])("%i stops the round: the runs after it are not touched, one log line, no message", async (status) => {
    const w = await twoRuns()
    vi.mocked(w.gh.listRecentPulls).mockRejectedValue(limited(status))
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const res = await reconcileAll(w.deps)
    expect(res).toEqual({ checked: 1, reconciled: 0, skipped: 0, failed: 1 })
    expect(w.gh.listRecentPulls).toHaveBeenCalledTimes(1)
    expect(err.mock.calls.map((c) => c.join(" "))).toEqual([`[tickets] sweep: a run failed github_rate_limited status=${status} retry_after=42`])
    // the second run was not claimed: it is still the first in the queue
    expect(await w.store.listActiveSprintRuns(5)).toHaveLength(2)
    err.mockRestore()
  })

  it("the reconcile of one run throws the limit up (not swallowed by a step); other errors of a step are only logged by code", async () => {
    const w = await twoRuns()
    vi.mocked(w.gh.listBranches).mockRejectedValue(new GithubRateLimitError(403, null))
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(reconcile(w.deps, "u1")).rejects.toBeInstanceOf(GithubRateLimitError)
    err.mockClear()
    const w2 = await twoRuns()
    vi.mocked(w2.gh.listBranches).mockRejectedValue(Object.assign(new Error("boom https://x/?token=abc"), { status: 502 }))
    await expect(reconcile(w2.deps, "u1")).resolves.toMatchObject({ ran: true })
    const lines = err.mock.calls.map((c) => c.join(" "))
    expect(lines).toContain("[tickets] reconcile branches failed github_http status=502")
    expect(lines.join("\n")).not.toMatch(/boom|token|https/)
    err.mockRestore()
  })
})

describe("unlinkAndRebind", () => {
  it("passes the GitHub limit up (the unlink is already written); another read failure is only logged", async () => {
    const w = await twoRuns()
    const t = w.byCode("SLOT-101")
    w.ticketRuns.get(t.id)!.pr_number = 5
    const loop = { run: (await w.store.getSprintRun("sr1"))!, tickets: await w.store.listTicketRuns("sr1"), repo: { owner: "org", name: "slotly-octo" } } as never
    vi.mocked(w.gh.listOpenPulls).mockRejectedValue(new GithubRateLimitError(403, 10))
    await expect(unlinkAndRebind(w.deps, loop, t, 5, "2027-01-11T14:05:00Z")).rejects.toBeInstanceOf(GithubRateLimitError)
    expect(w.byCode("SLOT-101").pr_number).toBeNull()

    w.ticketRuns.get(t.id)!.pr_number = 6
    vi.mocked(w.gh.listOpenPulls).mockRejectedValue(Object.assign(new Error("x"), { status: 502 }))
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(unlinkAndRebind(w.deps, loop, t, 6, "2027-01-11T14:06:00Z")).resolves.toBe(true)
    expect(err.mock.calls.map((c) => c.join(" "))).toEqual(["[tickets] rebind after closing pr failed github_http status=502"])
    err.mockRestore()
  })
})

describe("log lines of errors", () => {
  it("errorCode / errorLine give a controlled code and status, never the message", () => {
    expect(errorCode(new GithubRateLimitError(429, 5))).toEqual({ code: "github_rate_limited", status: 429 })
    expect(errorCode(Object.assign(new Error("x"), { status: 502 }))).toEqual({ code: "github_http", status: 502 })
    expect(errorCode(new DbError("tickets select", "secret"))).toEqual({ code: "db_error" })
    expect(errorCode(new ReportInvalidError("x"))).toEqual({ code: "report_invalid" })
    expect(errorCode(new Error("x"))).toEqual({ code: "unknown" })
    expect(errorCode("text")).toEqual({ code: "unknown" })
    expect(errorLine("sweep", Object.assign(new Error("password=1"), { status: 500 }))).toBe("[tickets] sweep github_http status=500")
    expect(errorLine("sweep", new DbError("t", "password=1"))).toBe("[tickets] sweep db_error at=t")
  })
})

describe("errorCode: Node system error codes", () => {
  const withCode = (code: unknown) => Object.assign(new Error("connect to 10.0.0.1 failed"), { code })
  it("a Node code of the shape E[A-Z0-9_]+ (up to 32 characters) is kept, without a status", () => {
    expect(errorCode(withCode("ECONNRESET"))).toEqual({ code: "unknown", nodeCode: "ECONNRESET" })
    expect(errorLine("sweep", withCode("ETIMEDOUT"))).toBe("[tickets] sweep unknown errno=ETIMEDOUT")
    expect(errorCode(withCode("E" + "A".repeat(31)))).toMatchObject({ nodeCode: "E" + "A".repeat(31) })
  })
  it("any other code is unknown, and the text of the error is never printed", () => {
    for (const bad of ["E" + "A".repeat(32), "econnreset", "ERR code", "SELECT 1", "PGRST301", "", 42, null, undefined, "E"]) {
      expect(errorCode(withCode(bad))).toEqual({ code: "unknown" })
    }
    expect(errorLine("sweep", withCode("secret=1"))).toBe("[tickets] sweep unknown")
  })
  it("an HTTP status wins over a Node code", () => {
    expect(errorCode(Object.assign(withCode("ECONNRESET"), { status: 502 }))).toEqual({ code: "github_http", status: 502 })
  })
})

describe("DbError in the log", () => {
  it("logErrorDetailed prints the code and the fixed label only, never the driver message", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    logErrorDetailed("kai pr X", new DbError("tickets select", 'relation "secret_table" password=hunter2'))
    expect(err.mock.calls.map((c) => c.join(" "))).toEqual(['[tickets] kai pr X db_error at=tickets select what="tickets select"'])
    err.mockRestore()
  })
})

describe("DbError: label and database code in the log, never the message", () => {
  const secret = 'relation "secret_table" password=hunter2 sk-ant-123'
  it.each(["42P01", "23505", "PGRST116", "PGRST205"])("prints the code %s", (code) => {
    expect(errorLine("x", new DbError("memories select", secret, code), "memory")).toBe(`[memory] x db_error at=memories select code=${code}`)
  })
  it("prints no code that has not the shape of one (text, lower case, wrong length)", () => {
    for (const bad of ["password=hunter2", "42p01", "4204", "PGRST1", "PGRST1234", "", undefined, null, 42, "not_found "]) {
      expect(errorLine("x", new DbError("memories select", secret, bad))).toBe("[tickets] x db_error at=memories select")
    }
  })
  it("a missing row is code=not_found", async () => {
    expect(errorLine("x", new DbError("personas select", "persona missing", "not_found"), "memory")).toBe("[memory] x db_error at=personas select code=not_found")
  })
  it("the message of the error never reaches a log line", () => {
    const e = new DbError("memories select", secret, "42P01")
    for (const line of [errorLine("x", e), `${errorLine("x", e)} ${logDetail(e)}`]) {
      expect(line).not.toMatch(/secret_table|hunter2|sk-ant/)
    }
  })
})

describe("reconcileAll: one user, two active runs", () => {
  it("each run is reconciled by its id, so the queue moves for both", async () => {
    const w = world({ runs: [{ id: "sr1", user_id: "u1" }, { id: "sr2", user_id: "u1", sprint_id: "s2", sprint_position: 2, repo: "org/second", repo_id: 901, ticket_prefix: "SLOT" }] })
    await w.start()
    await w.deps.store.insertTicketRuns([{ user_id: "u1", sprint_run_id: "sr2", ticket_id: "t201", status: "open", started_at: null }])
    expect(await reconcileAll(w.deps)).toEqual({ checked: 2, reconciled: 2, skipped: 0, failed: 0 })
    // both were claimed: a second sweep at once finds both throttled
    expect(await reconcileAll(w.deps)).toEqual({ checked: 2, reconciled: 0, skipped: 2, failed: 0 })
  })
})

describe("listActiveSprintRuns order (memory model of the store)", () => {
  it("never reconciled first, then the least recently reconciled; completed runs are left out", async () => {
    const w = world({ runs: [{ id: "a" }, { id: "b", repo_id: 902 }, { id: "c", repo_id: 903 }, { id: "d", repo_id: 904, completed_at: "2027-01-01T00:00:00Z" }] })
    await w.store.claimReconcile("a", 60, new Date(2000))
    await w.store.claimReconcile("b", 60, new Date(1000))
    expect((await w.store.listActiveSprintRuns(10)).map((r) => r.id)).toEqual(["c", "b", "a"])
    expect((await w.store.listActiveSprintRuns(2)).map((r) => r.id)).toEqual(["c", "b"])
  })
})
