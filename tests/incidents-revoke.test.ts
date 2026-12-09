import { afterEach, describe, expect, it, vi } from "vitest"
import { handleTicketEvent } from "@/lib/tickets/handle-event"
import { reconcile } from "@/lib/tickets/reconcile"
import { startNextSprint } from "@/lib/retro/start-sprint"
import { startProject } from "@/lib/projects/start-project"
import { resendInvite } from "@/lib/projects/resend-invite"
import { createSupabaseIncidentStore } from "@/lib/incidents/store"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { createSupabaseRetroStore } from "@/lib/retro/store"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { createSupabaseChatStore } from "@/lib/chat/store"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
import { sweepRevokes, REVOKE_SWEEP_LIMIT, REVOKE_SWEEP_MAX_AGE_MS } from "@/lib/incidents/revoke"
import { INCIDENT_ROWS_PER_HOUR, sweepIncidents } from "@/lib/incidents/incident"
import { buildIncidentMessage, LAST_MESSAGE_LINE } from "@/lib/incidents/message"
import { classifyRunPath } from "@/lib/incidents/path"
import { createGradeFileGithub, encodeContentsPath } from "@/lib/incidents/github"
import { GithubRateLimitError } from "@/lib/tickets/errors"
import { FakeSupabase } from "./stubs/fake-supabase"
import { BOT_ID, incidentTicketDeps, incidentWorld, workflowRunPayload, type FakeOwner } from "./stubs/incident-world"

const A: FakeOwner = { user_id: "ua", github_id: 42, login: "student-a", repo: "org/slotly-a" }
const B: FakeOwner = { user_id: "ub", github_id: 77, login: "student-b", repo: "org/slotly-b" }
const OWNERS = { 900: A, 901: B }
const FOREIGN = ".github/workflows/evil.yml"
const GRADE = ".github/workflows/grade.yml"

afterEach(() => vi.restoreAllMocks())

const feed = (w: ReturnType<typeof incidentWorld>, payload: ReturnType<typeof workflowRunPayload>, opts: { paused?: boolean } = {}) => {
  const t = incidentTicketDeps(w.incidents, opts)
  return handleTicketEvent(t.deps, "workflow_run", payload.action, payload).then(() => t)
}
const quiet = () => {
  vi.spyOn(console, "info").mockImplementation(() => undefined)
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  vi.spyOn(console, "error").mockImplementation(() => undefined)
}

describe("taking access away (RL-17, PR 2)", () => {
  it("a foreign workflow started by the student from their own repository: access is revoked once, every run of the repository is marked, the message says so", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.revokeCalls).toEqual([{ repo: "org/slotly-a", repoId: 900, githubId: 42 }])
    expect(w.marks.has(900)).toBe(true)
    expect(w.rows[0].revoked_at).not.toBeNull()
    expect(w.sent[0]).toContain("Access: REVOKED")
  })

  it("a repeated event, `completed` of the same run and a second run do not revoke again", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "requested" }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, action: "completed" }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 6, path: FOREIGN, action: "requested" }))
    expect(w.revokeCalls).toHaveLength(1)
  })

  it("a run of GitHub itself (dynamic/) started by the student is a notice only", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: "dynamic/pages/pages-build-deployment", actorId: 42 }))
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]).toContain("Access: not touched")
  })

  it("a run from a fork (a pull request of a second account, also one the student approved) never takes access away, even with the student as actor", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, headRepoId: 5555, actorId: 42 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 6, path: FOREIGN, headRepoId: 5555, actorId: 31337 }))
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.marks.size).toBe(0)
    expect(w.sent).toHaveLength(2)
    expect(w.sent[0]).toContain("Access: not touched")
  })

  it("a run from the own repository started by someone else does not take access away", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 31337 }))
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.rows[0].by_student).toBe(false)
  })

  it("a student between sprints or after both (the owner is found among all runs) is revoked the same", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 901, runId: 9, path: FOREIGN, actorId: 77 }))
    expect(w.revokeCalls[0].repoId).toBe(901)
  })

  it("two students: the incident of one does not touch the other", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect([...w.marks]).toEqual([900])
    expect(w.revokeCalls.map((c) => c.githubId)).toEqual([42])
    await feed(w, workflowRunPayload({ repoId: 901, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.revokeCalls).toHaveLength(1)
  })

  it("an account whose deletion was confirmed: nothing is recorded, revoked or sent", async () => {
    quiet()
    const w = incidentWorld({ 900: { ...A, deleting: true } })
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.rows).toHaveLength(0)
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent).toHaveLength(0)
  })

  it("during the pause: the incident is recorded, access is not revoked, the message says so; the cron does it after the pause and says so", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.paused = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.rows).toHaveLength(1)
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent[0]).toContain("Access: NOT revoked yet")
    expect((await sweepRevokes(w.incidents)).revoked).toBe(0)
    expect(w.revokeCalls).toHaveLength(0)
    w.state.paused = false
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 1, revoked: 1, failed: 0 })
    expect(w.marks.has(900)).toBe(true)
    expect(w.sent).toHaveLength(2)
    expect(w.sent[1]).toContain("access revoked")
  })

  it("a failed revoke (GitHub error): recorded, the message says not revoked, the cron finishes it; the log has no detail", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRevoke = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.marks.size).toBe(0)
    expect(w.sent[0]).toContain("Access: NOT revoked yet")
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toMatch(/secret|student-a|slotly-a/)
    expect((await sweepRevokes(w.incidents)).failed).toBe(1)
    w.state.failRevoke = false
    expect((await sweepRevokes(w.incidents)).revoked).toBe(1)
    expect(w.marks.has(900)).toBe(true)
  })

  it("a rate limit during the revoke is saved as a pause and the revoke waits", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.incidents.access = { revoke: async () => { throw new GithubRateLimitError(429, 60) } }
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.pause.remember).toHaveBeenCalled()
    expect(w.marks.size).toBe(0)
  })

  it("a refusal of the revoker (a repository that does not match) is not marked and is logged with a code", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.incidents.access = { revoke: async () => ({ status: "refused", code: "id_mismatch" }) }
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.marks.size).toBe(0)
    expect(vi.mocked(console.warn).mock.calls.flat().join(" ")).toContain("code=id_mismatch")
  })

  it("without a revoker (Preview) nothing is revoked and the message says it is not available", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.incidents.access = undefined
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.sent[0]).toContain("not available in this environment")
  })

  it("the decision does not depend on the message limit: the fourth run of the hour is suppressed but a revoke that was not done is tried", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRevoke = true
    for (const id of [1, 2, 3, 4]) await feed(w, workflowRunPayload({ repoId: 900, runId: id, path: FOREIGN, actorId: 42 }))
    expect(w.sent).toHaveLength(3)
    expect(w.rows[3].suppressed_at).not.toBeNull()
    w.state.failRevoke = false
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.marks.has(900)).toBe(true)
    // the run is suppressed (no message of its own), so the revoke that was really done is told by the short message (one)
    expect(w.sent).toHaveLength(4)
    expect(w.sent[3]).toContain("access revoked")
    await sweepRevokes(w.incidents)
    await sweepRevokes(w.incidents)
    expect(w.sent).toHaveLength(4)
  })

  it("over the row limit the run is not recorded but access is still taken away (the student's own bucket is counted apart from strangers')", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    // strangers' fork runs fill THEIR bucket: the student's first incident is recorded
    for (let i = 1; i <= INCIDENT_ROWS_PER_HOUR; i++) await feed(w, workflowRunPayload({ repoId: 900, runId: i, path: FOREIGN, headRepoId: 5555, actorId: 31337 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1000, path: FOREIGN, actorId: 42 }))
    expect(w.rows.some((r) => r.run_id === 1000)).toBe(true)
    expect(w.marks.has(900)).toBe(true)
    // the student fills their own bucket with notices of GitHub's runs: a foreign workflow is not recorded, access is still taken away
    const x = incidentWorld(OWNERS)
    x.state.failRevoke = false
    for (let i = 1; i <= INCIDENT_ROWS_PER_HOUR; i++) await feed(x, workflowRunPayload({ repoId: 900, runId: i, path: "dynamic/pages/x", actorId: 42 }))
    expect(x.rows).toHaveLength(INCIDENT_ROWS_PER_HOUR)
    await feed(x, workflowRunPayload({ repoId: 900, runId: 2000, path: FOREIGN, actorId: 42 }))
    expect(x.rows).toHaveLength(INCIDENT_ROWS_PER_HOUR)
    expect(x.marks.has(900)).toBe(true)
    // no row, no message of its own: the revoke is told by the short message
    expect(x.sent.at(-1)).toContain("access revoked")
  })

  it("a second incident after the revoke (one push with two workflows): both rows carry the mark, both messages say REVOKED, the cron has nothing to do and sends nothing", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1, path: FOREIGN, actorId: 42 }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 2, path: ".github/workflows/other.yml", actorId: 42 }))
    expect(w.rows.map((r) => r.revoked_at !== null)).toEqual([true, true])
    expect(w.revokeCalls).toHaveLength(1)
    expect(w.sent.every((t) => t.includes("Access: REVOKED") && !t.includes("NOT revoked"))).toBe(true)
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
    expect(w.sent).toHaveLength(2)
  })

  it("a mark that stopped halfway (the second update failed) is finished by the next call, without a second GitHub call or an extra message", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failMarkRows = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1, path: FOREIGN, actorId: 42 }))
    expect(w.rows[0].revoked_at).toBeNull()
    expect(w.revokeCalls).toHaveLength(1)
    expect(w.sent[0]).toContain("NOT revoked yet")
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 1, revoked: 0, failed: 0 })
    expect(w.rows[0].revoked_at).not.toBeNull()
    expect(w.revokeCalls).toHaveLength(1)
    // the owner was told "not revoked yet": the finishing sends the short message, once
    expect(w.sent).toHaveLength(2)
    expect(w.sent[1]).toContain("access revoked")
    expect((await sweepRevokes(w.incidents)).checked).toBe(0)
    expect(w.sent).toHaveLength(2)
  })

  it("a mark that stopped halfway and the next incident is suppressed by the limit: the short message is sent once (not only after `done`)", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failMarkRows = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 1, path: FOREIGN, actorId: 42 }))
    expect(w.sent).toHaveLength(1)
    // two more messages of the hour are already counted, so the next incident is suppressed
    for (const run_id of [2, 3]) w.rows.push({ ...w.rows[0], id: `x${run_id}`, run_id, revoked_at: w.clock.now })
    await feed(w, workflowRunPayload({ repoId: 900, runId: 4, path: FOREIGN, actorId: 42 }))
    expect(w.rows.at(-1)?.suppressed_at).not.toBeNull()
    expect(w.revokeCalls).toHaveLength(1)
    expect(w.sent).toHaveLength(2)
    expect(w.sent[1]).toContain("access revoked")
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect((await sweepRevokes(w.incidents)).checked).toBe(0)
    expect(w.sent).toHaveLength(2)
  })

  it("the third message of the hour warns that the next ones are suppressed; the first two do not", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    for (const id of [1, 2, 3, 4]) await feed(w, workflowRunPayload({ repoId: 900, runId: id, path: FOREIGN, actorId: 42 }))
    expect(w.sent).toHaveLength(3)
    expect(w.sent[0]).not.toContain(LAST_MESSAGE_LINE)
    expect(w.sent[1]).not.toContain(LAST_MESSAGE_LINE)
    expect(w.sent[2]).toContain(LAST_MESSAGE_LINE)
  })

  it("the cron selection is its own: 5 repositories, at most REVOKE_SWEEP_LIMIT per call, each repository once", async () => {
    quiet()
    const owners: Record<number, FakeOwner> = {}
    for (let i = 0; i < 5; i++) owners[900 + i] = { user_id: `u${i}`, github_id: 100 + i, login: `s${i}`, repo: `org/r${i}` }
    const w = incidentWorld(owners)
    w.state.failRevoke = true
    for (let i = 0; i < 5; i++) {
      await feed(w, workflowRunPayload({ repoId: 900 + i, runId: 1, path: FOREIGN, actorId: 100 + i }))
      await feed(w, workflowRunPayload({ repoId: 900 + i, runId: 2, path: FOREIGN, actorId: 100 + i }))
    }
    w.state.failRevoke = false
    w.revokeCalls.length = 0
    expect((await sweepRevokes(w.incidents)).revoked).toBe(REVOKE_SWEEP_LIMIT)
    expect(new Set(w.revokeCalls.map((c) => c.repoId)).size).toBe(REVOKE_SWEEP_LIMIT)
    expect((await sweepRevokes(w.incidents)).revoked).toBe(2)
    expect((await sweepRevokes(w.incidents)).checked).toBe(0)
  })

  it("the cron budget is hard: no repository is started when too little of the 20 s is left", async () => {
    quiet()
    const owners: Record<number, FakeOwner> = {}
    for (let i = 0; i < 3; i++) owners[900 + i] = { user_id: `u${i}`, github_id: 100 + i, login: `s${i}`, repo: `org/r${i}` }
    const w = incidentWorld(owners)
    w.state.failRevoke = true
    for (let i = 0; i < 3; i++) await feed(w, workflowRunPayload({ repoId: 900 + i, runId: 1, path: FOREIGN, actorId: 100 + i }))
    const slow = { ...w.incidents, access: { revoke: async () => { w.clock.now += 9_000; return { status: "done" as const } } } }
    expect((await sweepRevokes(slow)).checked).toBe(2)
  })

  it("a revoke done by the cron for an incident that was never told about adds no second message: the incident message says REVOKED itself", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRevoke = true
    w.state.failSend = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    w.state.failSend = false
    w.state.failRevoke = false
    expect((await sweepRevokes(w.incidents)).revoked).toBe(1)
    expect(w.sent).toHaveLength(0)
    w.clock.now += 200_000
    await sweepIncidents(w.incidents)
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]).toContain("Access: REVOKED")
  })

  it("the cron does nothing in the pause", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRevoke = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    w.state.failRevoke = false
    w.state.paused = true
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
  })
})

describe("the record of an incident is not lost (RL-17, audit of PR 1)", () => {
  it("one failed write is tried again and the incident is recorded and handled", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRecord = 1
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.state.recordCalls).toBe(2)
    expect(w.rows).toHaveLength(1)
    expect(w.marks.has(900)).toBe(true)
  })

  it("a write that fails on every try is thrown (the webhook frees the claim) and nothing is revoked on a guess", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRecord = 3
    await expect(feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))).rejects.toThrow()
    expect(w.state.recordCalls).toBe(3)
    expect(w.revokeCalls).toHaveLength(0)
    // the redelivery of the same event (the claim was freed) records it
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    expect(w.rows).toHaveLength(1)
  })
})

describe("grade.yml against main (RL-17, PR 2)", () => {
  const grade = (o: Partial<Parameters<typeof workflowRunPayload>[0]> = {}) => workflowRunPayload({ repoId: 900, runId: 7, path: GRADE, event: "pull_request", actorId: 42, headSha: "h1", ...o })
  const world = (blobs: Record<string, string>) => {
    const w = incidentWorld(OWNERS)
    w.files.blobs = blobs
    return w
  }

  it("a changed grade.yml on a pull request: an incident of its own kind and access is revoked", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    await feed(w, grade())
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0]).toMatchObject({ kind: "modified_grade", by_student: true })
    expect(w.marks.has(900)).toBe(true)
    expect(w.sent[0]).toContain("grade.yml differs from main")
  })

  it("a changed grade.yml run by push or workflow_dispatch from a branch without a PR is compared too", async () => {
    quiet()
    for (const event of ["push", "workflow_dispatch"]) {
      const w = world({ h1: "evil", main: "good" })
      await feed(w, grade({ event }))
      expect(w.rows[0]?.kind).toBe("modified_grade")
      expect(w.revokeCalls).toHaveLength(1)
    }
  })

  it("the same file as main: no incident; a ref suffix of the path is allowed", async () => {
    quiet()
    const w = world({ h1: "good", main: "good" })
    await feed(w, grade({ path: `${GRADE}@refs/pull/3/merge` }))
    expect(w.rows).toHaveLength(0)
    expect(w.githubCalls).toEqual(["blob:h1", "blob:main"])
  })

  it("any difference from main is a violation: a version that main had before (an old branch after a template update) is an incident, no history is read", async () => {
    quiet()
    const w = world({ h1: "old", main: "new", c2: "old", c1: "new" })
    await feed(w, grade())
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0].kind).toBe("modified_grade")
    expect(w.githubCalls).toEqual(["blob:h1", "blob:main"])
  })

  it("a run started by the bot of our App (Kai's PR) is never an incident and GitHub is not asked", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    await feed(w, grade({ actorId: BOT_ID }))
    expect(w.rows).toHaveLength(0)
    expect(w.githubCalls).toHaveLength(0)
  })

  it("a changed grade.yml started by someone else: recorded, no revoke", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    await feed(w, grade({ actorId: 31337 }))
    expect(w.rows).toHaveLength(1)
    expect(w.revokeCalls).toHaveLength(0)
  })

  it("a run from a fork with a changed grade.yml: recorded as modified_grade for the owner only, access is never taken away; the file is read through the base repository", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    await feed(w, grade({ headRepoId: 5555, actorId: 42 }))
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0]).toMatchObject({ kind: "modified_grade", by_student: false })
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.marks.size).toBe(0)
    expect(w.githubRepos).toEqual(["org/secret-name", "org/secret-name"])
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]).toContain("Access: not touched")
  })

  it("a run from a fork with the same grade.yml: nothing", async () => {
    quiet()
    const w = world({ h1: "good", main: "good" })
    await feed(w, grade({ headRepoId: 5555 }))
    expect(w.githubCalls).toEqual(["blob:h1", "blob:main"])
    expect(w.rows).toHaveLength(0)
  })

  it("a run from a fork whose commit cannot be read (404 or an error): no incident, no revoke, no crash, the normal handling goes on", async () => {
    quiet()
    const missing = world({ main: "good" })
    await feed(missing, grade({ headRepoId: 5555 }))
    const broken = world({ h1: "evil", main: "good" })
    broken.state.failGithub = true
    const t = await feed(broken, grade({ headRepoId: 5555, action: "completed" }))
    expect(t.deps.store.findActiveSprintRun).toHaveBeenCalled()
    expect(missing.rows.length + broken.rows.length).toBe(0)
    expect(missing.revokeCalls.length + broken.revokeCalls.length).toBe(0)
  })

  it("during the pause GitHub is not asked", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    w.state.paused = true
    await feed(w, grade())
    expect(w.githubCalls).toHaveLength(0)
    expect(w.rows).toHaveLength(0)
  })

  it("a 404 (no file at the commit or on main) is no incident and never revokes", async () => {
    quiet()
    const w = world({ main: "good" })
    await feed(w, grade())
    const x = world({ h1: "evil" })
    await feed(x, grade())
    expect(w.rows.length + x.rows.length).toBe(0)
    expect(w.revokeCalls.length + x.revokeCalls.length).toBe(0)
  })

  it("an error of GitHub (403) is logged with a code, revokes nothing and the grade handling goes on", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    w.state.failGithub = true
    const t = await feed(w, grade({ action: "completed" }))
    expect(t.deps.store.findActiveSprintRun).toHaveBeenCalled()
    expect(w.rows).toHaveLength(0)
    expect(w.revokeCalls).toHaveLength(0)
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toMatch(/secret|student-a/)
  })

  it("a rate limit while comparing is saved as a pause", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    w.incidents.github = { fileBlobSha: async () => { throw new GithubRateLimitError(429, 30) } }
    await feed(w, grade())
    expect(w.pause.remember).toHaveBeenCalled()
    expect(w.rows).toHaveLength(0)
  })

  it("an ordinary grade run is handled as before: the normal handling still runs, nothing is recorded", async () => {
    quiet()
    const w = world({ h1: "good", main: "good" })
    const t = await feed(w, grade({ action: "completed" }))
    expect(t.deps.store.findActiveSprintRun).toHaveBeenCalledTimes(1)
    expect(w.rows).toHaveLength(0)
  })

  it("a branch called fix.yml with the real grade.yml: one Contents read for the literal file, no file = grade (no incident, no revoke)", async () => {
    quiet()
    const w = world({ h1: "good", main: "good" })
    await feed(w, grade({ path: `${GRADE}@fix.yml`, headBranch: "fix.yml", event: "push" }))
    expect(w.rows).toHaveLength(0)
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.githubCalls).toEqual([`file:${GRADE}@fix.yml@h1`, "blob:h1", "blob:main"])
  })

  it("a branch called x.yml and a REAL file grade.yml@x.yml: a foreign file, access is taken away", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.files.literal.add(`${GRADE}@x.yml@head-sha`)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    expect(w.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: true })
    expect(w.revokeCalls).toHaveLength(1)
    expect(w.sent).toHaveLength(1)
  })

  it("the literal file check fails (403), is paused, or the run is from a fork: a notice only, never silent, never a revoke", async () => {
    quiet()
    const failed = incidentWorld(OWNERS)
    failed.state.failGithub = true
    await feed(failed, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    const paused = incidentWorld(OWNERS)
    paused.state.paused = true
    await feed(paused, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    const fork = incidentWorld(OWNERS)
    await feed(fork, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42, headRepoId: 5555 }))
    for (const w of [failed, paused, fork]) {
      expect(w.rows).toHaveLength(1)
      expect(w.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: false })
      expect(w.revokeCalls).toHaveLength(0)
      expect(w.sent).toHaveLength(1)
    }
    expect(paused.githubCalls).toHaveLength(0)
    expect(fork.githubCalls).toHaveLength(0)
  })

  it.each([["a#b.yml"], ["a%23b.yml"], ["a b.yml"]])("a branch %s (not a plain file name): no request to GitHub, a notice only, access is not taken away", async (branch) => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@${branch}`, headBranch: branch, actorId: 42 }))
    expect(w.githubCalls).toEqual([])
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: false })
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent).toHaveLength(1)
  })

  it("a plain branch x.yml: exactly one Contents read; a file that exists takes access away for the student's run, no file = grade", async () => {
    quiet()
    const found = incidentWorld(OWNERS)
    found.files.literal.add(`${GRADE}@x.yml@head-sha`)
    await feed(found, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    expect(found.githubCalls).toEqual([`file:${GRADE}@x.yml@head-sha`])
    expect(found.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: true })
    expect(found.revokeCalls).toHaveLength(1)
    const missing = incidentWorld(OWNERS)
    await feed(missing, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    expect(missing.githubCalls.filter((c) => c.startsWith("file:"))).toEqual([`file:${GRADE}@x.yml@head-sha`])
    expect(missing.rows).toHaveLength(0)
    expect(missing.revokeCalls).toHaveLength(0)
  })

  it("the path of the Contents request is encoded by segments, once: slashes stay, # % @ and spaces are escaped; grade.yml is unchanged", async () => {
    expect(encodeContentsPath(GRADE)).toBe(GRADE)
    expect(encodeContentsPath(`${GRADE}@a#b.yml`)).toBe(".github/workflows/grade.yml%40a%23b.yml")
    expect(encodeContentsPath(`${GRADE}@a%23b.yml`)).toBe(".github/workflows/grade.yml%40a%2523b.yml")
    expect(encodeContentsPath(".github/workflows/a b?.yml")).toBe(".github/workflows/a%20b%3F.yml")
    const request = vi.fn(async () => ({ data: { type: "file", sha: "abc" } }))
    const gh = createGradeFileGithub(async () => ({ request }) as never)
    expect(await gh.fileBlobSha("org/repo", `${GRADE}@a#b.yml`, "sha1")).toBe("abc")
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/contents/{+path}", { owner: "org", repo: "repo", path: ".github/workflows/grade.yml%40a%23b.yml", ref: "sha1" })
  })

  it("the incident of the caller itself (suppressed over the limit) does not make an extra short message when the other marked row was never told about", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    for (const runId of [1, 2, 3]) await feed(w, workflowRunPayload({ repoId: 900, runId, path: FOREIGN, actorId: 42 }))
    expect(w.sent).toHaveLength(3)
    // an unsent, unmarked row of the same student (the message is still to come), then a run that is suppressed by the limit
    w.rows.push({ ...w.rows[0], id: "pending", run_id: 10, notified_at: null, suppressed_at: null, revoked_at: null })
    await feed(w, workflowRunPayload({ repoId: 900, runId: 4, path: FOREIGN, actorId: 42 }))
    expect(w.rows.at(-1)?.suppressed_at).not.toBeNull()
    expect(w.rows.find((r) => r.id === "pending")?.revoked_at).not.toBeNull()
    expect(w.sent).toHaveLength(3)
  })

  it("a rate limit during the literal file check is saved as a pause and the run is a notice", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.incidents.github = { fileBlobSha: async () => { throw new GithubRateLimitError(429, 30) } }
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "x.yml", actorId: 42 }))
    expect(w.pause.remember).toHaveBeenCalled()
    expect(w.rows[0]).toMatchObject({ by_student: false })
    expect(w.revokeCalls).toHaveLength(0)
  })

  it("grade.yml@x.yml while the branch is another: a foreign file, access is taken away; the same with a second @branch", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml`, headBranch: "main", actorId: 42 }))
    expect(w.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: true })
    expect(w.revokeCalls).toHaveLength(1)
    const v = incidentWorld(OWNERS)
    await feed(v, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@x.yml@main`, headBranch: "main", actorId: 42 }))
    expect(v.revokeCalls).toHaveLength(1)
    expect(v.githubCalls).toHaveLength(0)
  })

  it("an unclear path (no file name, no known ref): recorded as a notice only, access is not taken away even for the student's own run", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: `${GRADE}@odd`, headBranch: "main", actorId: 42 }))
    expect(w.rows).toHaveLength(1)
    expect(w.rows[0]).toMatchObject({ kind: "foreign_workflow", by_student: false })
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent).toHaveLength(1)
  })

  it("a fork: grade.yml is compared once, on `requested`; other actions ask GitHub for nothing", async () => {
    quiet()
    const w = world({ h1: "evil", main: "good" })
    await feed(w, grade({ headRepoId: 5555, action: "completed" }))
    await feed(w, grade({ headRepoId: 5555, action: "in_progress" }))
    expect(w.githubCalls).toHaveLength(0)
    expect(w.rows).toHaveLength(0)
    await feed(w, grade({ headRepoId: 5555, action: "requested" }))
    expect(w.githubCalls).toEqual(["blob:h1", "blob:main"])
    expect(w.rows[0]).toMatchObject({ kind: "modified_grade", by_student: false })
    expect(w.revokeCalls).toHaveLength(0)
  })

  it("the own repository is compared on both `requested` and `completed` as before", async () => {
    quiet()
    const w = world({ h1: "good", main: "good" })
    await feed(w, grade({ action: "requested" }))
    await feed(w, grade({ action: "completed" }))
    expect(w.githubCalls).toEqual(["blob:h1", "blob:main", "blob:h1", "blob:main"])
  })
})

describe("the path rule (RL-17, PR 2)", () => {
  it("exactly grade.yml and a known ref (`@refs/...`) are grade", () => {
    expect(classifyRunPath(GRADE)).toBe("grade")
    expect(classifyRunPath(`${GRADE}@refs/heads/x`, "x")).toBe("grade")
    expect(classifyRunPath(`${GRADE}@refs/pull/1/merge`, "feature")).toBe("grade")
    expect(classifyRunPath(`${GRADE}@refs/heads/a@b`, "a@b")).toBe("grade")
    expect(classifyRunPath(`${GRADE}@feature/x`, "other")).toBe("grade")
  })
  it("the suffix is the branch of the run (also as refs/heads/...): grade; a branch that looks like a workflow file needs the Contents check", () => {
    expect(classifyRunPath(`${GRADE}@main`, "main")).toBe("grade")
    expect(classifyRunPath(`${GRADE}@a@b`, "a@b")).toBe("grade")
    expect(classifyRunPath(`${GRADE}@fix.yml`, "fix.yml")).toBe("check")
    expect(classifyRunPath(`${GRADE}@fix.yaml`, "refs/heads/fix.yaml")).toBe("check")
  })
  it("a file called grade.yml@...yml is foreign: another branch, a second @branch, a ref cut off that leaves a file name", () => {
    expect(classifyRunPath(`${GRADE}@x.yml`, "main")).toBe("foreign")
    expect(classifyRunPath(`${GRADE}@x.yml`, null)).toBe("foreign")
    expect(classifyRunPath(`${GRADE}@x.yml@main`, "main")).toBe("foreign")
    expect(classifyRunPath(`${GRADE}@x.yml@x.yml`, "x.yml")).toBe("foreign")
    expect(classifyRunPath(`${GRADE}@x.yml@refs/heads/main`, "main")).toBe("foreign")
  })
  it("no file name and no known ref (an empty suffix, an unknown suffix, an unknown branch): ambiguous", () => {
    expect(classifyRunPath(`${GRADE}@`, "main")).toBe("ambiguous")
    expect(classifyRunPath(`${GRADE}@main`, null)).toBe("ambiguous")
    expect(classifyRunPath(`${GRADE}@odd`, "main")).toBe("ambiguous")
    expect(classifyRunPath(`${GRADE}@a@refs/x`, "main")).toBe("ambiguous")
  })
  it("other paths: a path without `@` is foreign, dynamic/ is GitHub's", () => {
    expect(classifyRunPath(FOREIGN, "main")).toBe("foreign")
    expect(classifyRunPath(".github/workflows/grade.yml.evil.yml", "main")).toBe("foreign")
    expect(classifyRunPath(".github/workflows/evil.yml@refs/heads/main", "main")).toBe("foreign")
    expect(classifyRunPath("dynamic/pages/x", null)).toBe("github_run")
  })
})

describe("the message", () => {
  const ctx = { id: "i", kind: "foreign_workflow" as const, path: FOREIGN, event: "push", by_student: true, run_id: 5, repo_id: 900, login: "student-a", repo: "org/slotly-a", revoked: false, notified: false }
  it("says what happened to the access and that a run in progress is not cancelled", () => {
    expect(buildIncidentMessage({ ...ctx, revoked: true })).toContain("Access: REVOKED")
    expect(buildIncidentMessage(ctx)).toContain("NOT revoked yet")
    expect(buildIncidentMessage({ ...ctx, by_student: false })).toContain("Access: not touched")
    expect(buildIncidentMessage(ctx)).toContain("cancel it by hand")
    expect(buildIncidentMessage(ctx)).not.toContain("later change")
  })
})

describe("the mark access_revoked_at (RL-17, PR 2)", () => {
  const db = () =>
    new FakeSupabase({
      users: [
        { id: "ua", github_id: 42, github_login: "a", deletion_started_at: null },
        { id: "ub", github_id: 77, github_login: "b", deletion_started_at: null },
      ],
      sprint_runs: [
        { id: "r1", user_id: "ua", repo_id: 900, repo: "org/slotly-a", completed_at: "2027-01-12T00:00:00Z", access_revoked_at: null },
        { id: "r2", user_id: "ua", repo_id: 900, repo: "org/slotly-a", completed_at: null, access_revoked_at: null },
        { id: "r3", user_id: "ub", repo_id: 901, repo: "org/slotly-b", completed_at: null, access_revoked_at: null },
      ],
      repo_incidents: [
        { id: "i1", user_id: "ua", repo_id: 900, run_id: 1, kind: "foreign_workflow", by_student: true, created_at: "2027-01-12T00:00:00Z", revoked_at: null, notified_at: null, suppressed_at: null },
        { id: "i2", user_id: "ua", repo_id: 900, run_id: 2, kind: "foreign_workflow", by_student: false, created_at: "2027-01-12T00:00:00Z", revoked_at: null, notified_at: null, suppressed_at: null },
      ],
    })

  it("markRevoked marks EVERY sprint run of the repository and only the incidents of the student's own runs; the other student is untouched", async () => {
    const fake = db()
    const store = createSupabaseIncidentStore(fake.client as never)
    expect(await store.isRevoked(900)).toBe(false)
    await store.markRevoked(900)
    expect(fake.tables.sprint_runs.map((r) => [r.id, r.access_revoked_at !== null])).toEqual([["r1", true], ["r2", true], ["r3", false]])
    expect(fake.tables.repo_incidents.map((r) => r.revoked_at !== null)).toEqual([true, false])
    expect(await store.isRevoked(900)).toBe(true)
    expect(await store.isRevoked(901)).toBe(false)
    // a run that is finished is found by the owner lookup (a student between sprints)
    expect((await store.findOwner(900))?.github_id).toBe(42)
  })

  it("hasRevokedAccess (start and retro stores): only the marked user is refused", async () => {
    const fake = db()
    await createSupabaseIncidentStore(fake.client as never).markRevoked(900)
    const start = createSupabaseStartStore(fake.client as never)
    const retro = createSupabaseRetroStore(fake.client as never)
    expect([await start.hasRevokedAccess("ua"), await start.hasRevokedAccess("ub")]).toEqual([true, false])
    expect([await retro.hasRevokedAccess("ua"), await retro.hasRevokedAccess("ub")]).toEqual([true, false])
  })

  it("the reconcile skips a marked run and asks GitHub for nothing", async () => {
    const run = { id: "r2", user_id: "ua", repo_id: 900, completed_at: null, access_revoked_at: "2027-01-12T00:00:00Z" }
    const deps = { store: { findActiveSprintRunForUser: vi.fn(async () => run), getSprintRun: vi.fn(async () => run) }, gh: {} } as never
    expect(await reconcile(deps, "ua")).toEqual({ ran: false })
    expect(await reconcile(deps, "ua", { runId: "r2", sweep: true })).toEqual({ ran: false })
  })

  it("the sweep list leaves marked runs out", async () => {
    const calls: [string, unknown[]][] = []
    const chain: Record<string, unknown> = {}
    for (const m of ["select", "is", "not", "eq", "or", "order"]) chain[m] = (...a: unknown[]) => (calls.push([m, a]), chain)
    chain.limit = async () => ({ data: [], error: null })
    await createSupabaseTicketStore({ from: () => chain } as never).listActiveSprintRuns(5)
    expect(calls).toContainEqual(["is", ["access_revoked_at", null]])
  })

  it("the review queue lists the pending reviews of a marked sprint run too (no `not in` list in the URL): the worker closes them as stale before any diff or AI call", async () => {
    const fake = new FakeSupabase({
      users: [{ id: "ua", deletion_started_at: null }, { id: "ub", deletion_started_at: null }],
      sprint_runs: [{ id: "r1", user_id: "ua", access_revoked_at: "2027-01-12T00:00:00Z" }, { id: "r2", user_id: "ub", access_revoked_at: null }],
      ticket_runs: [{ id: "t1", sprint_run_id: "r1", user_id: "ua" }, { id: "t2", sprint_run_id: "r2", user_id: "ub" }],
      reviews: [
        { id: "rev1", user_id: "ua", ticket_run_id: "t1", status: "pending", lease_until: null, updated_at: "2027-01-12T00:00:01Z" },
        { id: "rev2", user_id: "ub", ticket_run_id: "t2", status: "pending", lease_until: null, updated_at: "2027-01-12T00:00:02Z" },
      ],
    })
    expect(await createSupabaseReviewStore(fake.client as never).listPendingIds(10)).toEqual(["rev1", "rev2"])
    expect(fake.journal.some((j) => j.table === "ticket_runs" || j.table === "sprint_runs")).toBe(false)
  })

  it("the chat store reports the mark of the sprint run of the ticket (the chat refuses such a student before any AI call)", async () => {
    const fake = new FakeSupabase({
      sprint_runs: [{ id: "r1", user_id: "ua", access_revoked_at: "2027-01-12T00:00:00Z" }, { id: "r2", user_id: "ub", access_revoked_at: null }],
      tickets: [{ id: "k1", code: "SLOT-101", title: "t", description: "d", acceptance_criteria: [] }],
      ticket_runs: [
        { id: "t1", sprint_run_id: "r1", user_id: "ua", ticket_id: "k1", status: "in_progress" },
        { id: "t2", sprint_run_id: "r2", user_id: "ub", ticket_id: "k1", status: "in_progress" },
      ],
    })
    const store = createSupabaseChatStore(fake.client as never)
    expect((await store.getTicket("ua", "t1"))?.accessRevoked).toBe(true)
    expect((await store.getTicket("ub", "t2"))?.accessRevoked).toBe(false)
  })

  it("start of the next sprint is refused for a marked user before anything is written", async () => {
    const deps = { hasRevokedAccess: async () => true, saveWorkOnNext: vi.fn(), startNext: vi.fn(), ensureTicketRuns: vi.fn() }
    expect(await startNextSprint(deps as never, "ua")).toEqual({ ok: false })
    expect(deps.saveWorkOnNext).not.toHaveBeenCalled()
    expect(deps.startNext).not.toHaveBeenCalled()
  })

  const marked = () => ({
    hasRevokedAccess: async () => true,
    getUser: vi.fn(async () => ({ github_login: "octo", access_status: "active", github_id: 42, deletion_started_at: null })),
    getSprint: vi.fn(async () => ({ id: "s", projectName: "Slotly", templateRepo: "t" })),
    findRun: vi.fn(async () => null),
    reserveRun: vi.fn(),
    completeRun: vi.fn(),
    setInviteStatus: vi.fn(),
    touchInviteChecked: vi.fn(),
  })

  it("start of the project and a new invitation are refused for a marked user: no repository, no invitation, no run", async () => {
    const store = marked()
    const getGh = vi.fn()
    expect(await startProject("ua", { store: store as never, getGh, org: "org" })).toEqual({ ok: false, reason: "forbidden" })
    expect(await resendInvite("ua", { store: store as never, getGh })).toEqual({ ok: false, reason: "forbidden" })
    expect(getGh).not.toHaveBeenCalled()
    expect(store.reserveRun).not.toHaveBeenCalled()
    expect(store.setInviteStatus).not.toHaveBeenCalled()
  })
})

describe("giving access back by hand, the age bound, the first record (RL-17, PR 2, round 2)", () => {
  /** What docs/ops/org-protection.md tells the owner to do: the mark of the sprint runs off, the incidents of the repository closed (the closed ones stay). */
  const giveBack = (w: ReturnType<typeof incidentWorld>, repoId: number) => {
    w.marks.delete(repoId)
    for (const r of w.rows) if (r.repo_id === repoId && r.revoked_at === null) r.revoked_at = w.clock.now
  }

  it("after the manual return nothing is revoked again: the cron does nothing, GitHub is not asked, no message", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    // a second incident the cron still had to finish
    w.state.failRevoke = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 6, path: FOREIGN, actorId: 42 }))
    w.state.failRevoke = false
    giveBack(w, 900)
    w.revokeCalls.length = 0
    const sent = w.sent.length
    w.clock.now += 10 * 60_000
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.sent).toHaveLength(sent)
    expect(w.marks.has(900)).toBe(false)
  })

  it("a redelivery of an old run after the manual return (a re-run, a GitHub repeat) does not revoke again", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    giveBack(w, 900)
    w.revokeCalls.length = 0
    const sent = w.sent.length
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, action: "completed" }))
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, action: "requested" }))
    expect(w.revokeCalls).toHaveLength(0)
    expect(w.marks.has(900)).toBe(false)
    expect(w.sent).toHaveLength(sent)
    // a NEW run is a new incident: it is revoked
    await feed(w, workflowRunPayload({ repoId: 900, runId: 7, path: FOREIGN, actorId: 42 }))
    expect(w.revokeCalls).toHaveLength(1)
  })

  it("a revoke that the first record deferred is finished by the cron, not by a repeated delivery", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.paused = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    w.state.paused = false
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, action: "completed" }))
    expect(w.revokeCalls).toHaveLength(0)
    expect((await sweepRevokes(w.incidents)).revoked).toBe(1)
  })

  it("triggering_actor: a stranger's re-run of the student's run is a notice only; the student's own or an absent field is as before", async () => {
    quiet()
    const other = incidentWorld(OWNERS)
    await feed(other, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, triggeringActorId: 31337 }))
    expect(other.rows[0].by_student).toBe(false)
    expect(other.revokeCalls).toHaveLength(0)
    expect(other.sent[0]).toContain("Access: not touched")
    const same = incidentWorld(OWNERS)
    await feed(same, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, triggeringActorId: 42 }))
    expect(same.revokeCalls).toHaveLength(1)
    const absent = incidentWorld(OWNERS)
    await feed(absent, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42, triggeringActorId: null }))
    expect(absent.rows[0].by_student).toBe(true)
    expect(absent.revokeCalls).toHaveLength(1)
  })

  it("the cron does not take a row older than 24 hours; exactly 24 hours is still taken", async () => {
    quiet()
    const w = incidentWorld(OWNERS)
    w.state.failRevoke = true
    await feed(w, workflowRunPayload({ repoId: 900, runId: 5, path: FOREIGN, actorId: 42 }))
    w.state.failRevoke = false
    w.revokeCalls.length = 0
    w.clock.now += REVOKE_SWEEP_MAX_AGE_MS + 1
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 0, revoked: 0, failed: 0 })
    expect(w.revokeCalls).toHaveLength(0)
    w.clock.now -= 1
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 1, revoked: 1, failed: 0 })
  })

  it("three fresh repositories that cannot be revoked hold the queue only until they are 24 hours old; a fourth is served after that, the reason is logged as a code", async () => {
    quiet()
    const owners: Record<number, FakeOwner> = {}
    for (let i = 0; i < 4; i++) owners[900 + i] = { user_id: `u${i}`, github_id: 100 + i, login: `s${i}`, repo: `org/r${i}` }
    const w = incidentWorld(owners)
    w.incidents.access = { revoke: async (t) => (t.repoId === 903 ? { status: "done" } : { status: "refused", code: "owner_mismatch" }) }
    for (let i = 0; i < 3; i++) await feed(w, workflowRunPayload({ repoId: 900 + i, runId: 1, path: FOREIGN, actorId: 100 + i }))
    w.state.paused = true
    w.clock.now += 3_600_000
    await feed(w, workflowRunPayload({ repoId: 903, runId: 1, path: FOREIGN, actorId: 103 }))
    w.state.paused = false
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 3, revoked: 0, failed: 3 })
    expect(vi.mocked(console.warn).mock.calls.flat().join(" ")).toContain("code=owner_mismatch")
    expect(vi.mocked(console.warn).mock.calls.flat().join(" ")).not.toMatch(/\bs0\b|org\/r0/)
    w.clock.now += REVOKE_SWEEP_MAX_AGE_MS - 3_600_000 + 1
    expect(await sweepRevokes(w.incidents)).toEqual({ checked: 1, revoked: 1, failed: 0 })
    expect(w.marks.has(903)).toBe(true)
  })
})
