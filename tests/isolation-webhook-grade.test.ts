import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, violations, type Case } from "./stubs/isolation-harness"
import type { Side, World } from "./stubs/two-users-world"
import { feed, HEAD, idsOf, misrouted, NO_PR, pullOf, quiet, reportOf, repoOf, swapOf, ticketRow, webhookCase, workflowEvent, patchBoth, type WebhookSpec } from "./stubs/webhook-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

/**
 * RL-51, scenario 1 (the grade report): `workflow_run` events of grade.yml on the REAL ticket store over the fake database with two
 * students (same ticket codes, PR numbers, head commits, run ids; different repositories). The report of the run is the one thing a student
 * writes that the platform reads: hostile reports are a report for another ticket code and a report that names a PR the ticket does not have;
 * hostile events are a run whose head repository is the repository of the OTHER student. An event of the acting student's repository changes the
 * expected rows of that student only (the counted result, the feed line, the block record, the late pass of a merged PR); every table of the
 * other student is compared deeply before and after, the journal of the fake and the ids given to the rpc models are checked.
 * THE SQL SIDE IS NOT PROVED HERE (minimal rpc models, tests/stubs/ticket-rpc-models.ts): see RL-52 and the SQL smoke tests.
 *
 * Covered: workflow_run completed for a PR in work (counted green run, a report of another ticket, a report of an unlinked PR, a run without a
 * report, a blocked PR), a late run of a PR merged without passing tests, an untrusted origin. Not covered: runs of other workflows or events
 * (a silent return before any database call), `cancelled`, the review hook and the memory (their deps are absent: RL-09 / RL-11 have their own tests).
 */
const RUN = 5001
const sha = HEAD[1]
const seedRun = (over?: (g: { artifacts: Map<number, Uint8Array | null | Error>; pullFiles: Map<number, never[]> }) => void): WebhookSpec["seed"] => (g, _w, side) => {
  g.pulls.set(8, pullOf(side, 8, { headSha: sha }))
  g.artifacts.set(RUN, reportOf("SLOT-102", sha, RUN, 8))
  over?.(g as never)
}
const event = (side: Side, extra: Record<string, unknown> = {}) => workflowEvent(side, RUN, sha, "slot-102-fix", extra)
const fail = (ok: boolean, text: string): string[] => (ok ? [] : [text])
const result = (w: World, side: Side) => ticketRow(w, side, 1).tests_result as Record<string, unknown>
const base = { event: "workflow_run", action: "completed" } as const

const GRADE_SPECS: WebhookSpec[] = [
  {
    ...base,
    name: "webhook workflow_run: a green run is counted for the ticket of the acting user",
    seed: seedRun(),
    payload: (side) => event(side),
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(result(w, side).status === "passed" && ticketRow(w, side, 1).last_run_id === RUN && ticketRow(w, side, 1).status === "in_review", "grade: the green run is not counted for the acting user"),
      ...fail(feed(w, side, "tests_result", `tests:${RUN}:1`).length === 1, "grade: no feed line of the acting user"),
    ],
  },
  {
    // The report is about SLOT-101 (a ticket that both students have, and the other student's too): it grades nothing.
    ...base,
    name: "webhook workflow_run: a report for another ticket code is an error of the acting user's ticket only",
    seed: (g, _w, side) => {
      g.pulls.set(8, pullOf(side, 8, { headSha: sha }))
      g.artifacts.set(RUN, reportOf("SLOT-101", sha, RUN, 8))
    },
    payload: (side) => event(side),
    writes: "ticket_runs",
    check: (w, side) => fail(result(w, side).error_kind === "no_tests" && ticketRow(w, side, 1).status === "in_progress", "grade: a report of another ticket must be an error of this ticket"),
  },
  {
    // The report names PR 9, which no ticket has: nothing is written anywhere.
    ...base,
    name: "webhook workflow_run: a report that names an unlinked PR changes nothing",
    seed: (g, _w, side) => {
      g.pulls.set(8, pullOf(side, 8, { headSha: sha }))
      g.artifacts.set(RUN, reportOf("SLOT-102", sha, RUN, 9))
    },
    payload: (side) => event(side),
  },
  {
    ...base,
    name: "webhook workflow_run: a run whose head repository is the other student's repository is not trusted",
    seed: seedRun(),
    payload: (side) => event(side, { head_repository: { id: repoOf(side === "a" ? "b" : "a").id } }),
  },
  {
    ...base,
    name: "webhook workflow_run: a PR that changes .github/ is blocked, the block is recorded for the acting user",
    seed: (g, _w, side) => {
      seedRun()?.(g, _w, side)
      g.pullFiles.set(8, [{ path: ".github/workflows/grade.yml", previousPath: null, status: "modified", changes: 1, patch: null }])
    },
    // Both students have a block of this head already (the world): the rows are cleared so that the new record is not a duplicate for either.
    prep: (w) => {
      w.fake.tables.ticket_blocks = []
    },
    payload: (side) => event(side),
    writes: "ticket_blocks",
    check: (w, side) => [
      ...fail(result(w, side).block_reason === "tests_or_ci_modified" && ticketRow(w, side, 1).last_run_id === RUN, "block: the result of the acting user has no block"),
      ...fail(w.fake.tables.ticket_blocks.filter((b) => b.user_id === idsOf(w, side).user && b.ticket_run_id === idsOf(w, side).tr[1] && b.reason === "tests_or_ci_modified").length === 1, "block: no block record of the acting user"),
    ],
  },
  {
    ...base,
    name: "webhook workflow_run: a run without a report is counted as no_report for the sole ticket at that head",
    seed: seedRun((g) => g.artifacts.set(RUN, null)),
    payload: (side) => event(side),
    writes: "ticket_runs",
    check: (w, side) => fail(result(w, side).error_kind === "no_report" && ticketRow(w, side, 1).no_report_run_id === RUN, "no report: not recorded for the acting user"),
  },
  {
    ...base,
    name: "webhook workflow_run: a late green run of a PR merged without passing tests closes the ticket of the acting user (listUnpassedMerges)",
    prep: (w) => patchBoth(w, 1, { ...NO_PR, merged_pr_number: 8, merged_head_sha: sha }),
    seed: (g, _w, side) => {
      g.pulls.set(8, pullOf(side, 8, { state: "closed", merged: true, mergedAt: "2027-01-12T11:00:00Z", headSha: sha }))
      g.artifacts.set(RUN, reportOf("SLOT-102", sha, RUN, 8))
    },
    payload: (side) => event(side),
    writes: "ticket_runs",
    check: (w, side) => fail(ticketRow(w, side, 1).status === "done" && ticketRow(w, side, 1).merged_pr_number === null && ticketRow(w, side, 1).last_run_id === RUN, "late pass: the ticket of the acting user is not done"),
  },
]

const CASES: Case[] = GRADE_SPECS.map((s) => webhookCase(s))
const orders = ["a-older", "b-older"] as const

describe("webhook workflow_run (grade) on the real store, two students (RL-51)", () => {
  beforeEach(() => quiet())

  it.each(orders.flatMap((order) => CASES.map((c) => [`${c.name} [${order}]`, { ...c, world: { ...c.world, order } }] as const)))("%s: only the acting user's rows change", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  it.each(GRADE_SPECS.filter((s) => s.writes !== undefined).map((s) => [s.name, s] as const))("%s: MIS-WIRED STORE (the other user's row ids) is caught", async (_name, s) => {
    const bad = webhookCase(s, (w, side) => (real) => misrouted(real, swapOf(w, side)))
    const found = (await violations(bad, "b", false)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:"))
    expect(found.length).toBeGreaterThan(0)
  })

  it.each(orders.flatMap((order) => (["a", "b"] as const).map((side) => [order, side] as const)))("the same run delivered twice (redelivery) changes the acting user's rows once, nothing of the other user [%s, acting %s]", async (order, side) => {
    const c = webhookCase(GRADE_SPECS[0])
    const twice: Case = { ...c, world: { order }, run: async (db, user, w, s) => (await c.run(db, user, w, s), c.run(db, user, w, s)), check: (w, s) => [...(c.check?.(w, s) ?? []), ...fail(ticketRow(w, s, 1).attempts === 2, "the run was counted twice")] }
    expect(await violations(twice, side, false)).toEqual([])
  })
})
