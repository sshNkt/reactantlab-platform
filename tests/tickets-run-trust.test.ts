import { afterEach, describe, expect, it, vi } from "vitest"
import { GRADE_RUN_UNTRUSTED, processGradeRunEvent, reconcileRunsFor, type GradeRun } from "@/lib/tickets/grade"
import type { GradeRunInfo, PullInfo } from "@/lib/tickets/github"
import { evMirrored as ev, HEAD, fixture, greenRun, openPull, pullPayload, reportZip, withRun, world } from "./stubs/ticket-world"

type World = ReturnType<typeof world>
const BRANCH = "slot-101-services-page"
const RUN_ID = 70
const UNTRUSTED_LOG = `[tickets] ${GRADE_RUN_UNTRUSTED} run ${RUN_ID}/1`

const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
afterEach(() => info.mockClear())

const loopOf = async (w: World) => ({ run: w.sprintRuns.get("sr1")!, repo: { owner: "org", name: "slotly-octo" }, repoUrl: "https://github.com/org/slotly-octo", tickets: await w.store.listTicketRuns("sr1") })
const runOf = (r: GradeRunInfo): GradeRun => ({ id: r.id, attempt: r.attempt, headSha: r.headSha, headBranch: r.headBranch, path: r.path, event: r.event ?? null, headRepoId: r.headRepoId, url: r.url, completedAt: r.completedAt })

/** SLOT-101 with an open PR #1 (branch BRANCH, head HEAD, into main) and a finished green run 70 of it, as GitHub shows it. */
async function openScenario() {
  const w = world()
  await w.start()
  await ev(w, "pull_request", "opened", pullPayload(1, BRANCH, HEAD))
  w.pulls.set(1, openPull(1, { headRef: BRANCH }))
  greenRun(w, "SLOT-101", HEAD, RUN_ID, 1)
  return w
}
/** The same, but PR #1 was merged before a passing run arrived (remembered as merged without passing). */
async function mergedScenario() {
  const w = world()
  await w.start()
  await ev(w, "pull_request", "opened", pullPayload(1, BRANCH, HEAD))
  await ev(w, "pull_request", "closed", pullPayload(1, BRANCH, HEAD, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
  w.pulls.set(1, openPull(1, { headRef: BRANCH, state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
  greenRun(w, "SLOT-101", HEAD, RUN_ID, 1)
  return w
}

type Mutation = (w: World, run: GradeRunInfo) => void
type Log = "untrusted" | "stale"
const setPull = (w: World, over: Partial<PullInfo>) => w.pulls.set(1, { ...w.pulls.get(1)!, ...over, updatedAt: "2027-01-12T11:00:00Z" })
/** Run-level and head.ref mismatches are "untrusted"; a PR that is not the current head of an open / merged PR into main of this repository is "stale". */
const mutations: Array<[string, Mutation, Log]> = [
  ["head.ref of the PR differs from head_branch of the run", (_w, r) => void (r.headBranch = "slot-101-other"), "untrusted"],
  ["head_branch of the run is missing", (_w, r) => void (r.headBranch = null), "untrusted"],
  ["head.sha of the PR differs from head_sha of the run", (w) => setPull(w, { headSha: "othersha" }), "stale"],
  ["base.ref of the PR is not main", (w) => setPull(w, { baseRef: "develop" }), "stale"],
  ["head.repo.id of the PR is a fork", (w) => setPull(w, { headRepoId: 555 }), "stale"],
  ["the run is from a fork repository", (_w, r) => void (r.headRepoId = 555), "untrusted"],
  ["path of the run is not grade.yml", (_w, r) => void (r.path = ".github/workflows/other.yml"), "untrusted"],
  ["path of the run is grade.yml@x.yml (not a ref)", (_w, r) => void (r.path = ".github/workflows/grade.yml@x.yml"), "untrusted"],
  ["event of the run is not pull_request", (_w, r) => void (r.event = "push"), "untrusted"],
]
const runMutations = mutations.filter(([, , log]) => log === "untrusted")

const entries: Array<[string, (w: World, merged: boolean) => Promise<void>]> = [
  [
    "workflow_run event",
    async (w) => {
      const loop = await loopOf(w)
      await processGradeRunEvent(w.deps, loop, runOf(w.runs.get(HEAD)![0]))
    },
  ],
  [
    "reconcile (list of runs)",
    async (w, merged) => {
      const loop = await loopOf(w)
      const ticket = loop.tickets.find((t) => t.id === w.byCode("SLOT-101").id)!
      const mergedRow = merged ? (await w.store.listUnpassedMerges("sr1"))[0] : undefined
      await reconcileRunsFor(w.deps, loop, ticket, w.runs.get(HEAD)!, HEAD, mergedRow)
    },
  ],
]

describe.each([
  ["open PR", openScenario, false],
  ["late pass of a merged PR", mergedScenario, true],
] as const)("grade run origin: %s", (_name, scenario, merged) => {
  describe.each(entries)("%s", (_entry, run) => {
    const counted = (w: World) => (merged ? w.byCode("SLOT-101").status === "done" : w.byCode("SLOT-101").tests_result?.run.id === RUN_ID)

    it("a correct run is counted", async () => {
      const w = await scenario()
      await run(w, merged)
      expect(counted(w)).toBe(true)
      expect(info).not.toHaveBeenCalledWith(UNTRUSTED_LOG)
    })

    it.each(mutations)("%s: not counted, nothing written, logged", async (_label, mutate, log) => {
      const w = await scenario()
      mutate(w, w.runs.get(HEAD)![0])
      const before = JSON.stringify(w.byCode("SLOT-101"))
      await run(w, merged)
      expect(counted(w)).toBe(false)
      expect(JSON.stringify(w.byCode("SLOT-101"))).toBe(before)
      expect(w.activity.filter((a) => a.kind === "tests_result" || a.kind === "merged")).toHaveLength(0)
      if (log === "untrusted") expect(info).toHaveBeenCalledWith(UNTRUSTED_LOG)
      else expect(info).toHaveBeenCalledWith(expect.stringContaining(`${merged ? "late" : "stale"} grade run ${RUN_ID} for SLOT-101`))
    })

    it("a path with a ref suffix is the grade workflow", async () => {
      const w = await scenario()
      w.runs.get(HEAD)![0].path = ".github/workflows/grade.yml@refs/heads/main"
      await run(w, merged)
      expect(counted(w)).toBe(true)
    })
  })
})

describe("grade run origin: a run without a report", () => {
  describe.each(entries)("%s", (_entry, run) => {
    it.each(runMutations)("%s: no_report is not written", async (_label, mutate) => {
      const w = await openScenario()
      w.artifacts.set(RUN_ID, null)
      mutate(w, w.runs.get(HEAD)![0])
      await run(w, false)
      expect(w.byCode("SLOT-101")).toMatchObject({ tests_result: null, attempts: 0, last_run_id: null, no_report_run_id: null })
    })

    it("a run without a report from the branch of the PR is still counted as no_report", async () => {
      const w = await openScenario()
      w.artifacts.set(RUN_ID, null)
      await run(w, false)
      expect(w.byCode("SLOT-101").tests_result).toMatchObject({ status: "error", error_kind: "no_report" })
    })
  })
})

describe("reconcile: an untrusted newer run does not hide the older correct one", () => {
  it.each([
    ["another branch", (r: GradeRunInfo) => void (r.headBranch = "slot-101-other")],
    ["a fork", (r: GradeRunInfo) => void (r.headRepoId = 555)],
  ])("%s", async (_label, spoil) => {
    for (const scenario of [openScenario, mergedScenario]) {
      const w = await scenario()
      const good = w.runs.get(HEAD)![0]
      const newer = { ...good, id: RUN_ID + 1 }
      spoil(newer)
      // A valid report of PR #1 for run 71: the run reaches the PR check (head.ref) and is refused there, not skipped as a blank one.
      w.artifacts.set(RUN_ID + 1, reportZip(withRun({ ...fixture("passed.json"), ticket: "SLOT-101", head_sha: HEAD, tested_sha: HEAD }, RUN_ID + 1, 1, 1)))
      w.runs.set(HEAD, [newer, good])
      const loop = await loopOf(w)
      const ticket = loop.tickets.find((t) => t.id === w.byCode("SLOT-101").id)!
      const mergedRow = scenario === mergedScenario ? (await w.store.listUnpassedMerges("sr1"))[0] : undefined
      await reconcileRunsFor(w.deps, loop, ticket, w.runs.get(HEAD)!, HEAD, mergedRow)
      // Run 71 was refused as untrusted (for "another branch": at the head.ref check, after a valid report), not as a stale head.
      expect(info).toHaveBeenCalledWith(`[tickets] ${GRADE_RUN_UNTRUSTED} run ${RUN_ID + 1}/1`)
      expect(info).not.toHaveBeenCalledWith(expect.stringMatching(new RegExp(`(stale|late) grade run ${RUN_ID + 1} `)))
      info.mockClear()
      if (scenario === mergedScenario) expect(w.byCode("SLOT-101").status).toBe("done")
      else expect(w.byCode("SLOT-101").tests_result?.run.id).toBe(RUN_ID)
    }
  })
})
