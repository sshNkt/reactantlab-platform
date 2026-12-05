import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, violations, type Case } from "./stubs/isolation-harness"
import { C, type Side, type World } from "./stubs/two-users-world"
import { feed, HEAD, idsOf, misrouted, NO_PR, passedResult, patchBoth, pullEvent, pullOf, pushEvent, quiet, SHA_NEW, swapOf, ticketRow, webhookCase, type WebhookSpec } from "./stubs/webhook-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

/**
 * RL-51, scenario 1 (push and pull_request events): the webhook handler `handleTicketEvent` on the REAL ticket store over the fake database with
 * two students who have the same ticket codes, PR numbers, branch names and head commits, and different repositories. An event of the
 * repository of the acting student changes the expected rows of that student and not one row of the other (deep comparison of every table of
 * the other student, the journal of the fake, the repositories GitHub was asked about, the ids given to the rpc models). Each case runs as B and as A,
 * in both orders of the runs. Hostile values: PR titles and branch names that name tickets of the sprint (the ticket of the other student has the
 * same code), an event of an unknown repository id with the name of the repository of B.
 * THE SQL SIDE IS NOT PROVED HERE (the rpc are minimal models, tests/stubs/ticket-rpc-models.ts): see RL-52 and the SQL smoke tests.
 *
 * Events covered: push (first push of a ticket, a second branch, the first push of a run without ticket runs, `deleted` tombstone, a push by our App
 * (Kai), an unknown branch of a locked ticket), pull_request opened / opened by Kai / synchronize / closed merged / closed unmerged with another open PR /
 * hostile title, an unknown repository.
 * Not covered here: `reopened` and `edited` (the same function as opened and synchronize), the other actions of pull_request (ignored by a list, no database
 * call), the PR that the reconcile creates for Kai (`ensureKaiPulls`, needs the GitHub write stub), the review and memory hooks (their deps are absent),
 * the SQL side (RL-52).
 */
const own = (w: World, side: Side) => ({ row: ticketRow(w, side, 1), ids: idsOf(w, side) })
const fail = (ok: boolean, text: string): string[] => (ok ? [] : [text])
const seedBranch = (name: string) => (g: { branches: Map<string, number>; branchShas: Map<string, string> }) => {
  g.branches.set(name, 1)
  g.branchShas.set(name, SHA_NEW)
}
const KAI_BRANCH = "kai/cancel-booking"
/** SLOT-102 is the code_review ticket with Kai's own branch (the course content is the same for both students). */
const kaiTicket = (w: World) => {
  const t = w.fake.tables.tickets.find((x) => x.code === "SLOT-102")
  if (t) Object.assign(t, { type: "code_review", branch_name: KAI_BRANCH })
}
/** Ticket 2 of both: nothing recorded yet, open (the first push of the ticket). */
const FRESH: WebhookSpec["prep"] = (w) => patchBoth(w, 1, { ...NO_PR, status: "open", branch: null, branch_pushed_at: null, pushed_at: null })

export const WEBHOOK_SPECS: WebhookSpec[] = [
  {
    name: "webhook push: the first push of a branch of the ticket (the steps Branch and Push)",
    prep: FRESH,
    seed: seedBranch("slot-102-fix"),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-102-fix"),
    writes: "ticket_runs",
    check: (w, side) => {
      const { row } = own(w, side)
      return [
        ...fail(row.branch === "slot-102-fix" && row.status === "in_progress" && row.pushed_at === "2027-01-12T12:00:00.000Z", "push: the branch, the status or the push time of the acting user is wrong"),
        ...fail(JSON.stringify(row.branch_obs).includes(SHA_NEW), "push: the head of the branch was not recorded for the acting user"),
        ...fail(feed(w, side, "branch_pushed", "branch_pushed:SLOT-102:slot-102-fix").length === 1, "push: no feed line of the acting user"),
      ]
    },
  },
  {
    name: "webhook push: a second branch of the ticket (setBranch, recordPush)",
    prep: (w) => patchBoth(w, 1, { ...NO_PR, branch: "slot-102", branch_pushed_at: "2027-01-11T09:00:00.000Z", pushed_at: "2027-01-11T09:00:00.000Z" }),
    seed: seedBranch("slot-102-v2"),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-102-v2"),
    writes: "ticket_runs",
    check: (w, side) => fail(own(w, side).row.branch === "slot-102-v2" && own(w, side).row.pushed_at === "2027-01-12T12:00:00.000Z", "push: the branch of the acting user did not move"),
  },
  {
    // Neither student has ticket runs yet: the first event creates them (loadLoop -> ensureTicketRuns -> insertTicketRuns) for the run found by the repository id only.
    name: "webhook push: a run without ticket runs gets them for its own user only",
    prep: (w) => {
      w.fake.tables.ticket_runs = []
    },
    seed: seedBranch("slot-101-start"),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-101-start"),
    writes: "ticket_runs",
    check: (w, side) => {
      const rows = w.fake.tables.ticket_runs
      return [
        ...fail(rows.length === 3 && rows.every((r) => r.user_id === idsOf(w, side).user && r.sprint_run_id === idsOf(w, side).run), "insertTicketRuns: three rows were expected, all of the acting user's run"),
        ...fail(rows.find((r) => r.ticket_id === C.tickets[0])?.status === "in_progress" && rows.filter((r) => r.status === "locked").length === 2, "the first ticket should be in progress after its push, the others locked"),
        ...fail(feed(w, side, "sprint_started", `sprint_started:${idsOf(w, side).run}`).length === 1, "no 'sprint started' line of the acting user"),
      ]
    },
  },
  {
    name: "webhook pull_request opened: the PR is linked to the ticket of its branch, not of its title (hostile title)",
    prep: (w) => patchBoth(w, 1, NO_PR),
    seed: (g, _w, side) => g.pulls.set(8, pullOf(side, 8, { title: "SLOT-101 fix: pretend this is the first ticket" })),
    event: "pull_request",
    action: "opened",
    payload: (side) => pullEvent(side, 8),
    writes: "ticket_runs",
    check: (w, side) => {
      const { row } = own(w, side)
      const first = ticketRow(w, side, 0)
      return [
        ...fail(row.pr_number === 8 && row.head_sha === SHA_NEW && row.pr_branch === "slot-102-fix", "pr opened: the PR is not linked to SLOT-102 of the acting user"),
        ...fail(first.status === "done" && first.pr_number === 7, "pr opened: the done ticket SLOT-101 of the acting user was touched"),
        ...fail(feed(w, side, "pr_opened", "pr_opened:8").length === 1, "pr opened: no feed line of the acting user"),
      ]
    },
  },
  {
    // The title names SLOT-103 (locked for both): the answer is a feed line for the acting user, written with the user of THE FOUND RUN.
    name: "webhook pull_request opened: a PR that names a locked ticket gets a feed line of its own user only",
    prep: (w) => patchBoth(w, 1, NO_PR),
    seed: (g, _w, side) => g.pulls.set(9, pullOf(side, 9, { headRef: "feature-x", title: "SLOT-103: sneaky" })),
    event: "pull_request",
    action: "opened",
    payload: (side) => pullEvent(side, 9),
    writes: "activity",
    check: (w, side) => fail(feed(w, side, "pr_not_linked", "pr_not_linked:9").length === 1 && ticketRow(w, side, 2).pr_number === null, "a locked ticket: one 'not linked' line, no link"),
  },
  {
    name: "webhook pull_request synchronize: a new head of the linked PR moves the ticket back to work",
    seed: (g, _w, side) => g.pulls.set(8, pullOf(side, 8)),
    event: "pull_request",
    action: "synchronize",
    payload: (side) => pullEvent(side, 8),
    writes: "ticket_runs",
    check: (w, side) => fail(own(w, side).row.head_sha === SHA_NEW && own(w, side).row.status === "in_progress", "synchronize: the head of the acting user was not updated"),
  },
  {
    name: "webhook pull_request closed (merged): the ticket of the acting user is done",
    prep: (w) => patchBoth(w, 1, { tests_result: passedResult(HEAD[1], 8) }),
    seed: (g, _w, side) => g.pulls.set(8, pullOf(side, 8, { state: "closed", merged: true, mergedAt: "2027-01-12T11:00:00Z", headSha: HEAD[1] })),
    event: "pull_request",
    action: "closed",
    payload: (side) => pullEvent(side, 8),
    writes: "ticket_runs",
    check: (w, side) => fail(own(w, side).row.status === "done" && own(w, side).row.merged_at === "2027-01-12T11:00:00.000Z", "merged: the ticket of the acting user is not done"),
  },
  {
    name: "webhook pull_request closed (not merged): unlinked, and the other open PR of the ticket is linked (GitHub read for the acting repository only)",
    seed: (g, _w, side) => {
      g.pulls.set(8, pullOf(side, 8, { state: "closed", headSha: HEAD[1] }))
      g.pulls.set(9, pullOf(side, 9, { headRef: "slot-102-b" }))
    },
    event: "pull_request",
    action: "closed",
    payload: (side) => pullEvent(side, 8),
    writes: "ticket_runs",
    check: (w, side) => fail(own(w, side).row.pr_number === 9 && own(w, side).row.pr_branch === "slot-102-b", "closed: the other PR was not linked for the acting user"),
  },
  {
    // The branch is gone at GitHub (404): a tombstone for the acting user's ticket only.
    name: "webhook push deleted: the tombstone of the branch is recorded for the acting user",
    prep: (w) => patchBoth(w, 1, { ...NO_PR, branch_obs: { "slot-102-fix": { sha: HEAD[1], at: "2027-01-11T09:00:00.000Z" } } }),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-102-fix", { deleted: true, commits: [] }),
    writes: "ticket_runs",
    check: (w, side) => fail(JSON.stringify(own(w, side).row.branch_obs) === JSON.stringify({ "slot-102-fix": { sha: null, at: "2027-01-12T12:00:00.000Z" } }), "deleted: no tombstone for the acting user"),
  },
  {
    // Kai's ticket (code_review) and a push by OUR App (sender 99): only the head is remembered, no step, no feed line.
    name: "webhook push by our App (Kai): only the head is recorded for the acting user",
    kai: true,
    prep: (w) => (kaiTicket(w), patchBoth(w, 1, NO_PR)),
    seed: seedBranch(KAI_BRANCH),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, KAI_BRANCH, { sender: { id: 99, login: "reactant-app[bot]" } }),
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(JSON.stringify(own(w, side).row.branch_obs).includes(SHA_NEW) && own(w, side).row.pushed_at !== "2027-01-12T12:00:00.000Z", "kai push: only the head should be recorded"),
      ...fail(feed(w, side, "branch_pushed", `branch_pushed:SLOT-102:${KAI_BRANCH}`).length === 0, "kai push: no feed line expected"),
    ],
  },
  {
    name: "webhook pull_request opened by our App (Kai): the PR is Kai's for the acting user",
    kai: true,
    prep: (w) => (kaiTicket(w), patchBoth(w, 1, { ...NO_PR, branch: null, branch_pushed_at: null })),
    seed: (g, _w, side) => g.pulls.set(8, pullOf(side, 8, { headRef: KAI_BRANCH, author: { id: 99, login: "reactant-app[bot]" } })),
    event: "pull_request",
    action: "opened",
    payload: (side) => pullEvent(side, 8),
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(own(w, side).row.pr_number === 8 && own(w, side).row.branch === KAI_BRANCH && own(w, side).row.branch_pushed_at !== null, "kai pr: not linked / step Branch missing for the acting user"),
      ...fail(feed(w, side, "kai_pr_opened", "kai_pr_opened:8").length === 1, "kai pr: no feed line of the acting user"),
    ],
  },
  {
    name: "webhook push: a branch of a locked ticket changes nothing",
    seed: seedBranch("slot-103-x"),
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-103-x"),
  },
  {
    // The id is unknown (no run), the name is the repository of B: the handler finds the run by the id only and never asks GitHub.
    name: "webhook push: an unknown repository id with the name of a student's repository changes nothing",
    event: "push",
    action: null,
    payload: (side) => pushEvent(side, "slot-102-fix", { repository: { id: 999, full_name: side === "a" ? "org/slotly-alpha" : "org/slotly-bravo" } }),
  },
]

const WEBHOOK_CASES: Case[] = WEBHOOK_SPECS.map((s) => webhookCase(s))
const orders = ["a-older", "b-older"] as const
const withOrder = (c: Case, order: (typeof orders)[number]): Case => ({ ...c, world: { ...c.world, order } })

describe("webhook push and pull_request events on the real store, two students (RL-51)", () => {
  beforeEach(() => quiet())

  it.each(orders.flatMap((order) => WEBHOOK_CASES.map((c) => [`${c.name} [${order}]`, withOrder(c, order)] as const)))("%s: only the acting user's rows change", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  it("the cases that change nothing are exactly the two hostile ones", () => {
    expect(WEBHOOK_SPECS.filter((s) => s.writes === undefined).map((s) => s.name)).toEqual([
      "webhook push: a branch of a locked ticket changes nothing",
      "webhook push: an unknown repository id with the name of a student's repository changes nothing",
    ])
  })

  it.each(["a", "b"] as const)("%s: a case that changes nothing leaves every table as it was", async (side) => {
    for (const c of WEBHOOK_CASES.filter((x) => x.refuses === true)) {
      let before = ""
      const watched: Case = { ...c, prep: (w) => (c.prep?.(w), (before = JSON.stringify(w.fake.tables))), check: (w) => (JSON.stringify(w.fake.tables) === before ? [] : ["a table changed"]) }
      expect(await violations(watched, side, false), c.name).toEqual([])
    }
  })

  // The cases can fail: the same case with a store that hands the id of the OTHER user's row to the database (the mistake of a refactoring) is red.
  it.each(WEBHOOK_SPECS.filter((s) => s.writes !== undefined).map((s) => [s.name, s] as const))("%s: MIS-WIRED STORE (the other user's row ids) is caught", async (_name, s) => {
    const bad = webhookCase(s, (w, side) => (real) => misrouted(real, swapOf(w, side)))
    const found = (await violations(bad, "b", false)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:"))
    expect(found.length).toBeGreaterThan(0)
  })
})
