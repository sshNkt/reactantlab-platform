import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, leaks, violations, type Case } from "./stubs/isolation-harness"
import { registerTicketRpcs } from "./stubs/ticket-rpc-models"
import { buildWorld, type Side, type World } from "./stubs/two-users-world"
import { githubOf, idsOf, makeHub, misrouted, NO_PR, NOW, patchBoth, pullOf, quiet, SHA_NEW, swapOf, ticketDeps, ticketRow } from "./stubs/webhook-world"
import { reconcile } from "@/lib/tickets/reconcile"
import { reconcileAll } from "@/lib/tickets/reconcile-all"
import type { TicketStore } from "@/lib/tickets/store"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

/**
 * RL-51, scenario 1 (the reconcile): `reconcile(deps, userId)` and the sweep `reconcileAll` on the REAL ticket store over the fake database
 * with two students who have the same codes, PR numbers and states and different repositories. The run of the user is found by the USER
 * filter (findActiveSprintRunForUser), so these cases HAVE a canary: with the filter off, B's reconcile is handed A's run (the first one in the
 * table), and the case is red (the code has a second guard, `run.user_id !== userId`; the case is red only by a leak in the journal or in the rows, a thrown error or a missing positive control is not counted).
 * The sweep takes runs by repository and goes through the same function; there each student's rows are changed from that student's repository only.
 * THE SQL SIDE IS NOT PROVED HERE (minimal rpc models, tests/stubs/ticket-rpc-models.ts): see RL-52 and the SQL smoke tests.
 *
 * PR 12 is used: the world has a `merged_unpassed` feed line of PR 8 for both students, which the reconcile remembers and skips.
 * Covered: the PR whose events were lost is found and linked (listRecentPulls, listUnpassedMerges, listUnpassedPrNumbers), a sprint left unsettled
 * is settled (sprint_settle), the throttle (claimReconcile), a run id of the other student as hostile input, the sweep over both users, one of them in deletion.
 * Kai's PR created by the reconcile (ensureKaiPulls, with the GitHub write stub): tests/isolation-kai-pr.test.ts (RL-53).
 * Not covered: the late pass (reconcileUnpassedMerges,
 * the same processMergedGradeRun as the webhook case in tests/isolation-webhook-grade.test.ts), the memory and the reviews (their deps are absent).
 */
const fail = (ok: boolean, text: string): string[] => (ok ? [] : [text])
const NOW_ISO = NOW.toISOString()
const runRow = (w: World, side: Side) => w.fake.tables.sprint_runs.find((r) => r.id === idsOf(w, side).run) ?? {}

type Spec = Pick<Case, "name" | "prep" | "check" | "writes"> & { seed?: (g: ReturnType<typeof makeHub>["repos"]["a"], side: Side) => void }
const reconcileCase = (c: Spec, wire?: (w: World, side: Side) => (real: TicketStore) => TicketStore): Case => ({
  ...c,
  prep: (w) => (registerTicketRpcs(w), c.prep?.(w)),
  run: async (db, user, w, side) => {
    const hub = makeHub((g, _w, s) => (c.seed ?? ((r, side) => r.pulls.set(12, pullOf(side, 12))))(g, s), w)
    const out = await reconcile(ticketDeps(db, hub, wire?.(w, side)), user)
    return { ran: out.ran, ...githubOf(hub) }
  },
})

const RECONCILE_SPECS: Spec[] = [
  {
    name: "reconcile: a PR whose events were lost is linked to the ticket of the acting user",
    prep: (w) => patchBoth(w, 1, NO_PR),
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(ticketRow(w, side, 1).pr_number === 12 && ticketRow(w, side, 1).head_sha === SHA_NEW, "reconcile: the PR is not linked for the acting user"),
      ...fail(runRow(w, side).reconciled_at === NOW_ISO, "reconcile: the throttle mark of the acting run is missing (claimReconcile)"),
    ],
  },
  {
    name: "reconcile: an unsettled sprint is settled for the run of the acting user",
    prep: (w) => patchBoth(w, 1, { status: "done", merged_at: "2027-01-12T10:00:00.000Z", merged_pr_number: null, merged_head_sha: null }),
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(ticketRow(w, side, 2).status === "open", "settle: the next ticket of the acting user was not opened"),
      ...fail(w.rpcCalls.some((c) => c.name === "sprint_settle" && c.args.p_sprint_run_id === idsOf(w, side).run), "settle: sprint_settle was not called with the run of the acting user"),
    ],
  },
  {
    // The push event was lost: the branch is found by the scan (reconcileBranches), its head differs from the record, it has commits ahead of main.
    name: "reconcile: a pushed branch whose event was lost is recorded as a push of the acting user (reconcileBranches)",
    prep: (w) => patchBoth(w, 1, { ...NO_PR, branch_obs: {} }),
    seed: (g) => {
      g.branches.set("slot-102-scan", 2)
      g.branchShas.set("slot-102-scan", SHA_NEW)
    },
    writes: "ticket_runs",
    check: (w, side) => [
      ...fail(ticketRow(w, side, 1).branch === "slot-102-scan" && ticketRow(w, side, 1).pushed_at === NOW_ISO, "scan: the branch and the push time of the acting user were not recorded"),
      ...fail(JSON.stringify(ticketRow(w, side, 1).branch_obs).includes(SHA_NEW), "scan: the head was not recorded for the acting user"),
    ],
  },
]
const RECONCILE_CASES: Case[] = RECONCILE_SPECS.map((c) => reconcileCase(c))

describe("reconcile on the real store, two students (RL-51)", () => {
  beforeEach(() => quiet())

  it.each(["a-older", "b-older"] as const)("%s: only the acting user's rows change", async (order) => {
    for (const c of RECONCILE_CASES) {
      const withOrder = { ...c, world: { order } }
      expect(await violations(withOrder, "b", false), c.name).toEqual([])
      expect(await violations(withOrder, "a", false), c.name).toEqual([])
    }
  })

  // CANARY: the user filter of findActiveSprintRunForUser is off, B is handed A's run; the case must be red by a leak (`leaks`: journal, result, rows, rpc ids), not by a thrown error or a failed check.
  it.each(RECONCILE_CASES.map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the case is red", async (_name, c) => {
    expect((await leaks(c, "b", true)).length).toBeGreaterThan(0)
  })

  it.each(RECONCILE_CASES.map((c) => [c.name, c] as const))("%s: MIS-WIRED STORE (the other user's row ids) is caught", async (_name, c) => {
    const spec = RECONCILE_SPECS.find((x) => x.name === c.name) as Spec
    const bad = reconcileCase(spec, (w, side) => (real) => misrouted(real, swapOf(w, side)))
    const found = await leaks(bad, "b", false)
    expect(found.length).toBeGreaterThan(0)
  })

  it("a run id of the other student as hostile input: nothing is reconciled, nothing is asked of GitHub, no row changes", async () => {
    const hostile: Case = {
      name: "reconcile: run id of the other user",
      refuses: true,
      readsForeign: "getSprintRun reads the row by the id that was handed in, and the code refuses because the run is not the user's (id-only read, listed in ID_ONLY)",
      prep: (w) => registerTicketRpcs(w),
      run: async (db, user, w, side) => {
        const hub = makeHub(() => undefined, w)
        const out = await reconcile(ticketDeps(db, hub), user, { runId: idsOf(w, side === "a" ? "b" : "a").run ?? "" })
        return { ran: out.ran, ...githubOf(hub) }
      },
      scalar: { a: { ran: false, github: [] }, b: { ran: false, github: [] } },
    }
    expect(await violations(hostile, "b", false)).toEqual([])
    expect(await violations(hostile, "a", false)).toEqual([])
  })

  describe("the sweep over all active runs (reconcileAll)", () => {
    const SHA_A = "4".repeat(40)
    const sweep = async (mark?: (w: World) => void) => {
      const w = buildWorld()
      registerTicketRpcs(w)
      patchBoth(w, 1, NO_PR)
      mark?.(w)
      env.admin = w.fake
      const hub = makeHub((g, _w, s) => g.pulls.set(12, pullOf(s, 12, { headSha: s === "a" ? SHA_A : SHA_NEW })), w)
      const counts = await reconcileAll(ticketDeps(w.fake.client, hub))
      return { w, hub, counts }
    }

    it("each student's rows are changed from that student's repository only (same PR number, different heads)", async () => {
      const { w, hub, counts } = await sweep()
      expect(counts).toMatchObject({ checked: 2, reconciled: 2, failed: 0 })
      expect([ticketRow(w, "a", 1).head_sha, ticketRow(w, "b", 1).head_sha]).toEqual([SHA_A, SHA_NEW])
      expect([ticketRow(w, "a", 1).pr_number, ticketRow(w, "b", 1).pr_number]).toEqual([12, 12])
      expect([...new Set(hub.calls)].sort()).toEqual(["org/slotly-alpha", "org/slotly-bravo"])
    })

    it("a second sweep inside the throttle changes no row of either student", async () => {
      const { w, hub } = await sweep()
      const before = w.fake.snapshot()
      const again = await reconcileAll(ticketDeps(w.fake.client, hub))
      expect(again).toMatchObject({ checked: 2, reconciled: 0, skipped: 2 })
      expect(w.fake.snapshot()).toEqual(before)
    })

    it("a student whose deletion was confirmed is not reconciled, and the other one is", async () => {
      const { w, counts } = await sweep((world) => {
        const a = world.fake.tables.users.find((u) => u.id === world.A.user)
        if (a) a.deletion_started_at = "2027-01-12T00:00:00.000Z"
      })
      expect(counts).toMatchObject({ checked: 1, reconciled: 1 })
      expect(ticketRow(w, "a", 1).pr_number).toBeNull()
      expect(ticketRow(w, "b", 1).pr_number).toBe(12)
    })
  })
})
