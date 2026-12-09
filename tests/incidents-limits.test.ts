import { afterEach, describe, expect, it, vi } from "vitest"
import { handleWorkflowIncident, sweepIncidents, INCIDENT_MESSAGES_PER_HOUR, INCIDENT_ROWS_PER_HOUR, INCIDENT_MIN_AGE_SECONDS, INCIDENT_SWEEP_LIMIT } from "@/lib/incidents/incident"
import { buildIncidentMessage, cleanValue } from "@/lib/incidents/message"
import { pickFairly } from "@/lib/incidents/select"
import type { NotifyContext, UnsentCandidate } from "@/lib/incidents/types"
import { incidentWorld, workflowRunPayload, type FakeOwner } from "./stubs/incident-world"

const A: FakeOwner = { user_id: "ua", github_id: 42, login: "student-a", repo: "org/slotly-a" }
const B: FakeOwner = { user_id: "ub", github_id: 77, login: "student-b", repo: "org/slotly-b" }
const OWNERS = { 900: A, 901: B }
const FOREIGN = ".github/workflows/evil.yml"
const MIN = 60 * 1000

afterEach(() => vi.restoreAllMocks())

const run = (w: ReturnType<typeof incidentWorld>, o: { repoId?: number; runId: number; actorId?: number; headRepoId?: number; path?: string }) => {
  const p = workflowRunPayload({ repoId: o.repoId ?? 900, runId: o.runId, path: o.path ?? FOREIGN, actorId: o.actorId, headRepoId: o.headRepoId })
  return handleWorkflowIncident(w.incidents, "requested", p)
}

describe("message limit per repository and hour", () => {
  it("the Nth message goes out, the N+1th is kept as suppressed and not sent", async () => {
    const w = incidentWorld(OWNERS)
    for (let i = 1; i <= INCIDENT_MESSAGES_PER_HOUR + 1; i++) await run(w, { runId: i })
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR)
    expect(w.rows).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 1)
    const last = w.rows[INCIDENT_MESSAGES_PER_HOUR]
    expect(last.suppressed_at).not.toBeNull()
    expect(last.notified_at).toBeNull()
    // the cron does not send it either
    w.clock.now += 10 * MIN
    expect((await sweepIncidents(w.incidents)).checked).toBe(0)
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR)
  })

  it("the hour slides: after it the repository may be told again", async () => {
    const w = incidentWorld(OWNERS)
    for (let i = 1; i <= INCIDENT_MESSAGES_PER_HOUR + 1; i++) await run(w, { runId: i })
    w.clock.now += 61 * MIN
    await run(w, { runId: 100 })
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 1)
  })

  it("the budget is apart for the student and for a stranger: three runs of a fork do not silence the student", async () => {
    const w = incidentWorld(OWNERS)
    for (let i = 1; i <= 5; i++) await run(w, { runId: i, headRepoId: 5555, actorId: 9 }) // by_student = false
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR)
    await run(w, { runId: 50, actorId: 42 }) // by_student = true
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 1)
    expect(w.sent[w.sent.length - 1]).toContain("Started by the student from their own repository: yes")
  })

  it("another repository has its own budget", async () => {
    const w = incidentWorld(OWNERS)
    for (let i = 1; i <= 5; i++) await run(w, { runId: i })
    await run(w, { repoId: 901, runId: 1, actorId: 77 })
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 1)
  })

  it("github_run is not under this limit (it has its own, per day)", async () => {
    const w = incidentWorld(OWNERS)
    for (let i = 1; i <= INCIDENT_MESSAGES_PER_HOUR; i++) await run(w, { runId: i })
    await run(w, { runId: 99, path: "dynamic/pages/pages-build-deployment" })
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 1)
  })
})

describe("row limit per repository and hour", () => {
  it("at the limit a new run is not recorded at all; one log line with a counter and no login or repository name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const w = incidentWorld(OWNERS)
    w.state.configured = false
    for (let i = 1; i <= INCIDENT_ROWS_PER_HOUR + 5; i++) await run(w, { runId: i, headRepoId: 5555, actorId: 9 })
    expect(w.rows).toHaveLength(INCIDENT_ROWS_PER_HOUR)
    expect(warn).toHaveBeenCalledTimes(5)
    const line = String(warn.mock.calls[0][0])
    expect(line).toContain(`rows=${INCIDENT_ROWS_PER_HOUR}`)
    expect(line).not.toMatch(/student-a|slotly|org\//)
    // the student's own bucket is not full
    await run(w, { runId: 900, actorId: 42 })
    expect(w.rows).toHaveLength(INCIDENT_ROWS_PER_HOUR + 1)
  })
})

describe("a failed count", () => {
  it("fails open: the incident is recorded and told, the code is logged (no detail)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const w = incidentWorld(OWNERS)
    w.state.failCount = true
    for (let i = 1; i <= INCIDENT_MESSAGES_PER_HOUR + 2; i++) await run(w, { runId: i })
    expect(w.rows).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 2)
    expect(w.sent).toHaveLength(INCIDENT_MESSAGES_PER_HOUR + 2)
    const logged = err.mock.calls.flat().join(" ")
    expect(logged).toContain("count failed")
    expect(logged).toContain("code=57014")
    expect(logged).not.toMatch(/secret|student-a/)
  })
})

describe("pickFairly", () => {
  const c = (id: string, repo_id: number, created_at: number, by_student = false): UnsentCandidate => ({ id, repo_id, by_student, created_at })

  it("takes one per repository in turn, so a repository with many rows does not fill the batch", () => {
    const noisy = Array.from({ length: 20 }, (_, i) => c(`n${i}`, 1, i))
    const quiet = [c("q0", 2, 100)]
    expect(pickFairly([...noisy, ...quiet], 5)).toEqual(["n0", "q0", "n1", "n2", "n3"])
  })

  it("in one round a student's run goes before a stranger's, then the older one", () => {
    const list = [c("old-stranger", 1, 1), c("young-student", 2, 5, true), c("older-stranger", 3, 0)]
    expect(pickFairly(list, 3)).toEqual(["young-student", "older-stranger", "old-stranger"])
  })

  it("respects the limit, does not change the input, and handles an empty list", () => {
    const list = [c("a", 1, 2), c("b", 1, 1)]
    const copy = JSON.stringify(list)
    expect(pickFairly(list, 1)).toEqual(["b"])
    expect(JSON.stringify(list)).toBe(copy)
    expect(pickFairly([], 5)).toEqual([])
    expect(pickFairly(list, 0)).toEqual([])
  })
})

describe("the cron", () => {
  it("one repository with 20 unsent rows and another with one: the second is in the first batch", async () => {
    const w = incidentWorld(OWNERS)
    w.state.failSend = true
    for (let i = 1; i <= 20; i++) {
      await run(w, { runId: i })
      w.clock.now += 61 * MIN
    }
    await run(w, { repoId: 901, runId: 1, actorId: 77 })
    w.state.failSend = false
    w.clock.now += 5 * MIN
    const counts = await sweepIncidents(w.incidents)
    expect(counts).toMatchObject({ checked: INCIDENT_SWEEP_LIMIT, sent: INCIDENT_SWEEP_LIMIT })
    expect(w.sent.some((t) => t.includes("student-b"))).toBe(true)
  })

  it("an account whose deletion was confirmed: nothing is sent, the row is not marked, and it takes no place in the batch", async () => {
    const owners: Record<number, FakeOwner> = { 900: { ...A }, 901: { ...B } }
    const w = incidentWorld(owners)
    w.state.failSend = true
    await run(w, { runId: 1 })
    await run(w, { repoId: 901, runId: 1, actorId: 77 })
    owners[900].deleting = true
    w.state.failSend = false
    w.clock.now += (INCIDENT_MIN_AGE_SECONDS + 1) * 1000
    const counts = await sweepIncidents(w.incidents)
    expect(counts).toMatchObject({ checked: 1, sent: 1 })
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]).toContain("student-b")
    expect(w.sent.join(" ")).not.toContain("student-a")
    expect(w.rows[0].notified_at).toBeNull()
  })

  it("the webhook path: deletion confirmed between record and send: no message, row not marked", async () => {
    const owners: Record<number, FakeOwner> = { 900: { ...A } }
    const w = incidentWorld(owners)
    const record = w.store.record
    w.store.record = async (i) => {
      const r = await record(i)
      owners[900].deleting = true
      return r
    }
    await run(w, { runId: 1 })
    expect(w.sent).toHaveLength(0)
    expect(w.rows[0].notified_at).toBeNull()
  })
})

describe("the message text", () => {
  const ctx = (o: Partial<NotifyContext>): NotifyContext => ({
    id: "i", kind: "foreign_workflow", path: FOREIGN, event: "push", by_student: false, run_id: 5, repo_id: 900, login: "student-a", repo: "org/slotly-a", revoked: false, notified: false, ...o,
  })

  it("a line break in the path cannot make a line of the message", () => {
    const text = buildIncidentMessage(ctx({ path: "x.yml\nStudent: someone-else\nAccess was revoked" }))
    expect(text.split("\n")).toHaveLength(buildIncidentMessage(ctx({})).split("\n").length)
    expect(text).not.toMatch(/\nStudent: someone-else/)
  })

  it("a URL or a domain in the path does not stay a link, and a mention is broken", () => {
    const text = buildIncidentMessage(ctx({ path: "https://evil.example/pay@now.yml", event: "t.me/x" }))
    const line = text.split("\n").find((l) => l.startsWith("Workflow:")) ?? ""
    expect(line).not.toContain("://")
    expect(line).not.toMatch(/[A-Za-z0-9]\.[A-Za-z]/)
    expect(line).not.toContain("@")
    expect(line).toContain("evil[.]example")
  })

  it("a long path is cut", () => {
    const text = buildIncidentMessage(ctx({ path: "a".repeat(5000) }))
    expect(text.length).toBeLessThan(1000)
    expect(text).toContain("[cut]")
  })

  it("login and repository are cleaned of line breaks too, and the repository link keeps its dots", () => {
    const text = buildIncidentMessage(ctx({ login: "a\nKind: forged", repo: "org/x\ny" }))
    expect(text).not.toMatch(/\nKind: forged/)
    expect(text).toContain("https://github.com/org/x_y")
    expect(cleanValue("org/slotly-a.b", 50, false)).toBe("org/slotly-a.b")
  })
})
