import { afterEach, describe, expect, it, vi } from "vitest"
import { handleTicketEvent } from "@/lib/tickets/handle-event"
import { classifyRunPath } from "@/lib/incidents/path"
import { handleWorkflowIncident, sweepIncidents, INCIDENT_MIN_AGE_SECONDS } from "@/lib/incidents/incident"
import { DbError } from "@/lib/tickets/errors"
import { incidentTicketDeps, incidentWorld, workflowRunPayload, type FakeOwner } from "./stubs/incident-world"

const A: FakeOwner = { user_id: "ua", github_id: 42, login: "student-a", repo: "org/slotly-a" }
const B: FakeOwner = { user_id: "ub", github_id: 77, login: "student-b", repo: "org/slotly-b" }
const OWNERS = { 900: A, 901: B }
const FOREIGN = ".github/workflows/evil.yml"

afterEach(() => vi.restoreAllMocks())

const feed = (w: ReturnType<typeof incidentWorld>, payload: ReturnType<typeof workflowRunPayload>, opts: { paused?: boolean } = {}) => {
  const t = incidentTicketDeps(w.incidents, opts)
  return handleTicketEvent(t.deps, "workflow_run", payload.action, payload).then(() => t)
}

describe("classifyRunPath", () => {
  it("grade.yml (also with a ref suffix) is grade; dynamic/ is GitHub's; the rest is foreign", () => {
    expect(classifyRunPath(".github/workflows/grade.yml")).toBe("grade")
    expect(classifyRunPath(".github/workflows/grade.yml@refs/heads/main")).toBe("grade")
    expect(classifyRunPath("dynamic/dependabot/dependabot-updates")).toBe("github_run")
    expect(classifyRunPath(FOREIGN)).toBe("foreign")
    expect(classifyRunPath(".github/workflows/grade.yml.evil.yml")).toBe("foreign")
  })
  it("a branch that looks like a file name: plain name = check, any other characters = ambiguous", () => {
    const p = (b: string) => classifyRunPath(`.github/workflows/grade.yml@${b}`, b)
    expect(p("x.yml")).toBe("check")
    expect(p("a#b.yml")).toBe("ambiguous")
    expect(p("a%23b.yml")).toBe("ambiguous")
    expect(p("a b.yml")).toBe("ambiguous")
    expect(p("é.yml")).toBe("ambiguous")
    expect(p("main")).toBe("grade")
  })
})

describe("workflow incidents (RL-17, PR 1)", () => {
  it("a foreign workflow: one record, one message with kind, login, repository, run, path, who started it, and the note that access stays", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, event: "push", actorId: 42 }))
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0]).toMatchObject({ repo_id: 900, run_id: 5, kind: "foreign_workflow", by_student: true, user_id: "ua" })
    expect(w.rows[0].notified_at).not.toBeNull()
    expect(w.sent).toHaveLength(1)
    const text = w.sent[0]
    expect(text).toContain("student-a")
    expect(text).toContain("https://github.com/org/slotly-a")
    expect(text).toContain("https://github.com/org/slotly-a/actions/runs/5")
    expect(text).toContain("[.]github/workflows/evil[.]yml")
    expect(text).toContain("Started by the student from their own repository: yes")
    expect(text).toContain("Access: REVOKED")
    expect(text).not.toContain("NOT revoked")
  })

  it("requested, completed and a redelivery of the same run: no duplicate record and no second message", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "requested" }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "completed" }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "requested" }))
    expect(w.rows).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
  })

  it("other actions (in_progress) record nothing", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "in_progress" }))
    expect(w.rows).toHaveLength(0)
  })

  it("grade.yml, an unknown repository and a user whose deletion was confirmed: nothing is recorded", async () => {
    const w = incidentWorld({ ...OWNERS, 902: { ...A, user_id: "uc", repo: "org/x", deleting: true } })
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1, path: ".github/workflows/grade.yml", event: "pull_request" }))
    await feed(w, workflowRunPayload({ repoId: 999, runId: 2, path: FOREIGN }))
    await feed(w, workflowRunPayload({ repoId: 902, runId: 3, path: FOREIGN }))
    expect(w.rows).toHaveLength(0)
    expect(w.sent).toHaveLength(0)
  })

  it("runs of GitHub itself (dynamic/): kind github_run, at most one message per repository per day", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 10, path: "dynamic/dependabot/dependabot-updates", actorId: 1 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 11, path: "dynamic/pages/pages-build-deployment" }))
    await feed(w, workflowRunPayload({ repoId: 901, runId: 12, path: "dynamic/pages/pages-build-deployment" }))
    expect(w.rows.map((r) => [r.repo_id, r.kind, r.suppressed_at !== null])).toEqual([
      [900, "github_run", false],
      [900, "github_run", true],
      [901, "github_run", false],
    ])
    expect(w.sent).toHaveLength(2)
    // the cron never sends a suppressed one
    w.clock.now += 10 * 60 * 1000
    const counts = await sweepIncidents(w.incidents)
    expect(counts.checked).toBe(0)
    expect(w.sent).toHaveLength(2)
    // a day later the repository may be told again
    w.clock.now += 24 * 60 * 60 * 1000
    await feed(w, workflowRunPayload({ repoId: 900, runId: 13, path: "dynamic/pages/pages-build-deployment" }))
    expect(w.sent).toHaveLength(3)
  })

  it("who started it: a run from a fork, or by another actor, is not by the student", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1, path: FOREIGN, headRepoId: 5555, actorId: 42 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 2, path: FOREIGN, actorId: 9 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 3, path: FOREIGN, actorId: 42 }))
    expect(w.rows.map((r) => r.by_student)).toEqual([false, false, true])
    expect(w.sent[0]).toContain("Started by the student from their own repository: no")
  })

  it("a finished run or a student between sprints (no active run): the incident is recorded all the same", async () => {
    const w = incidentWorld(OWNERS)
    const t = await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    // the active-run lookup finds nothing (as for a finished sprint), the incident does not depend on it
    expect((t.deps.store.findActiveSprintRun as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1)
    expect(w.rows).toHaveLength(1)
  })

  it("the pause after the GitHub rate limit: recorded and sent, GitHub is not asked", async () => {
    const w = incidentWorld(OWNERS)
    const t = await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }), { paused: true })
    expect(w.rows).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
    expect(t.ghCalls).not.toHaveBeenCalled()
    expect(t.deps.store.findActiveSprintRun).not.toHaveBeenCalled() // the rest of the handling stays paused as before
  })

  it("two students: one incident touches only its own record and message", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    expect(w.rows.every((r) => r.user_id === "ua" && r.repo_id === 900)).toBe(true)
    expect(w.sent[0]).not.toContain("student-b")
    await feed(w, workflowRunPayload({ repoId: 901, runId: 5, path: FOREIGN, actorId: 77 }))
    expect(w.rows.map((r) => [r.user_id, r.by_student])).toEqual([["ua", true], ["ub", true]])
    expect(w.sent[1]).toContain("student-b")
    expect(w.sent[1]).not.toContain("student-a")
  })

  it("a failure of Telegram: the event is handled, the record stays unsent, the cron sends it later", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const w = incidentWorld(OWNERS)
    w.state.failSend = true
    const t = await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    expect(t.deps.store.findActiveSprintRun).toHaveBeenCalled()
    expect(w.rows[0].notified_at).toBeNull()
    expect(err.mock.calls.flat().join(" ")).toContain("reason=network")
    // too young for the cron: the webhook has had its try only a moment ago
    expect((await sweepIncidents(w.incidents)).checked).toBe(0)
    w.clock.now += (INCIDENT_MIN_AGE_SECONDS + 1) * 1000
    w.state.failSend = false
    const counts = await sweepIncidents(w.incidents)
    expect(counts).toMatchObject({ checked: 1, sent: 1 })
    expect(w.rows[0].notified_at).not.toBeNull()
    expect(w.sent).toHaveLength(1)
    // sent: the next sweep has nothing to do
    expect((await sweepIncidents(w.incidents)).checked).toBe(0)
  })

  it("the cron takes at most 5 incidents per call and honours its time budget", async () => {
    const w = incidentWorld(OWNERS)
    w.state.failSend = true
    for (let i = 1; i <= 7; i++) {
      await feed(w, workflowRunPayload({ repoId: 900, runId: i, path: FOREIGN }))
      w.clock.now += 61 * 60 * 1000 // an hour apart: the message limit of one hour is not in play here
    }
    w.state.failSend = false
    w.clock.now += 5 * 60 * 1000
    expect(await sweepIncidents(w.incidents)).toMatchObject({ checked: 5, sent: 5 })
    expect(await sweepIncidents(w.incidents)).toMatchObject({ checked: 2, sent: 2 })
  })

  it("the 8 s budget is hard: a message that could pass it with its 5 s timeout is not started", async () => {
    const w = incidentWorld(OWNERS)
    w.state.failSend = true
    for (let i = 1; i <= 3; i++) await feed(w, workflowRunPayload({ repoId: 900, runId: i, path: FOREIGN }))
    w.state.failSend = false
    w.clock.now += 5 * 60 * 1000
    // every send takes 4 s of the (fake) clock: the first starts at 0 s (0 + 5 <= 8), the second would start at 4 s (4 + 5 > 8)
    w.notifier.send = async (text) => {
      w.sent.push(text)
      w.clock.now += 4000
    }
    expect(await sweepIncidents(w.incidents)).toMatchObject({ checked: 1, sent: 1 })
  })

  it("not configured (Preview, local): no error, one log line, nothing sent, the record waits", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const w = incidentWorld(OWNERS)
    w.state.configured = false
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0].notified_at).toBeNull()
    expect(w.sent).toHaveLength(0)
    expect(err).not.toHaveBeenCalled()
    expect(info.mock.calls.flat().filter((l) => String(l).includes("telegram not configured"))).toHaveLength(1)
    // configured later: the cron sends what waited
    w.state.configured = true
    w.clock.now += 5 * 60 * 1000
    expect((await sweepIncidents(w.incidents)).sent).toBe(1)
  })

  it("a failed record is tried again, then thrown so that the claim is freed; the log holds a code only (no detail)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const w = incidentWorld(OWNERS)
    w.store.record = async () => {
      throw new DbError("rpc repo_incident_record", "secret detail org/secret-name student-a", "23503")
    }
    const t = incidentTicketDeps(w.incidents)
    const payload = workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN })
    await expect(handleTicketEvent(t.deps, "workflow_run", payload.action, payload)).rejects.toBeInstanceOf(DbError)
    const logged = err.mock.calls.flat().join(" ")
    expect(logged).toContain("record failed")
    expect(logged).toContain("code=23503")
    expect(logged).not.toMatch(/secret|student-a/)
    expect(w.revokeCalls).toHaveLength(0)
  })

  it("an error of the normal handling does not undo the record", async () => {
    const w = incidentWorld(OWNERS)
    const t = incidentTicketDeps(w.incidents)
    ;(t.deps.store.findActiveSprintRun as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"))
    const payload = workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN })
    await expect(handleTicketEvent(t.deps, "workflow_run", payload.action, payload)).rejects.toThrow("boom")
    expect(w.rows).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
  })

  it("the path is cut by the store and blanked after the retention term", async () => {
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    w.clock.now += 31 * 24 * 60 * 60 * 1000
    expect((await sweepIncidents(w.incidents)).redacted).toBe(1)
    expect(w.rows[0].path).toBeNull()
  })

  it("handleWorkflowIncident ignores a payload without repository id, run id or path", async () => {
    const w = incidentWorld(OWNERS)
    await handleWorkflowIncident(w.incidents, "requested", { repository: {}, workflow_run: { path: FOREIGN } })
    await handleWorkflowIncident(w.incidents, "requested", { repository: { id: 900 }, workflow_run: { id: 5 } })
    await handleWorkflowIncident(w.incidents, null, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN }))
    expect(w.rows).toHaveLength(0)
  })
})
