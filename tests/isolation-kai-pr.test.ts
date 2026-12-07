import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, leaks, violations, type Case } from "./stubs/isolation-harness"
import { makeKaiHub } from "./stubs/kai-hub"
import { registerTicketRpcs } from "./stubs/ticket-rpc-models"
import type { Side, World } from "./stubs/two-users-world"
import { githubOf, idsOf, makeHub, misrouted, NO_PR, patchBoth, quiet, swapOf, ticketDeps, ticketRow } from "./stubs/webhook-world"
import { reconcile } from "@/lib/tickets/reconcile"
import type { TicketStore } from "@/lib/tickets/store"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

/**
 * RL-53 (the gap left by RL-51): the PR that the reconcile opens for Kai (`ensureKaiPulls`, called by `reconcile`) with two students on the REAL ticket store.
 * Both have the same ticket codes and states (SLOT-102 is a code_review ticket in progress without a PR, same branch name `slot-102`) and different repositories.
 * Kai's stub is one state per repository and journals every call with the repository (tests/stubs/kai-hub.ts); the writes (blobs, tree, commit, branch, PR)
 * are in the result of the case, so the harness fails when the other student's repository shows up there (it is one of the markers of the other user).
 * Positive control: the acting student has Kai's PR (commit and branch in the repository of the student, the PR linked to his ticket).
 * CANARY: the only user filter on this path is findActiveSprintRunForUser (the repository comes from the run found). With the filter off, B's reconcile is
 * handed A's run and reads A's rows: the case is red by a leak (the reads of A's rows in the journal), not by a thrown error. The code has a second guard (`run.user_id !== userId`) which stops the reconcile
 * before Kai, so the canary does not reach the writes; the destination of the writes is proved by the case DESTINATION CHECK below (both guards removed): its `writes` journal is non-empty and every line of it names A's repository.
 * A wrong repository in any write inside `ensureKaiPull` (createBlob, createTree, createCommit, createBranch, createPull) is caught by the `writes` journal
 * (checked by mutation on all five methods). Not proved: that there is no filter in the function itself that could be switched off; the webhook path (`handleTicketEvent` is the main caller of the same function, with the loop of the run
 * found by the repository id of the signed event; the reconcile is its repeat); the `options.runId` branch of `reconcile` (the cron sweep takes the run by id via
 * `getSprintRun` instead of `findActiveSprintRunForUser`, so only the `run.user_id !== userId` guard stands between it and a foreign run); the SQL side (RL-52); the file contents of Kai's commit (the same for everybody).
 */
const fail = (ok: boolean, text: string): string[] => (ok ? [] : [text])
const ticketTwo = (w: World, side: Side) => ticketRow(w, side, 1)

const kaiCase = (wire?: (w: World, side: Side) => (real: TicketStore) => TicketStore): Case => ({
  name: "reconcile: Kai's PR is opened in the repository of the acting student only",
  prep: (w) => {
    registerTicketRpcs(w)
    patchBoth(w, 1, { ...NO_PR, branch: null, started_at: "2027-01-12T09:00:00.000Z" })
    // the content table is shared: SLOT-102 is the code_review ticket of the sprint (Kai's PR) for both students
    for (const t of w.fake.tables.tickets) if (t.code === "SLOT-102") t.type = "code_review"
  },
  writes: "ticket_runs",
  run: async (db, user, w, side) => {
    const hub = makeHub(() => undefined, w)
    const kai = makeKaiHub(hub)
    const out = await reconcile({ ...ticketDeps(db, hub, wire?.(w, side)), kai: kai.deps }, user)
    return { ran: out.ran, ...githubOf(hub), writes: kai.writes, kaiCalls: kai.journal }
  },
  check: (w, side) => {
    const full = `org/slotly-${side === "a" ? "alpha" : "bravo"}`
    const t = ticketTwo(w, side)
    return [
      ...fail(typeof t.pr_number === "number" && t.pr_branch === "slot-102", "Kai's PR is not linked to the ticket of the acting student"),
      ...fail(w.fake.tables.activity.some((a) => a.user_id === idsOf(w, side).user && a.kind === "kai_pr_opened"), `no kai_pr_opened line for ${full}`),
    ]
  },
})

describe("Kai's PR created by the reconcile, two students (RL-53)", () => {
  beforeEach(() => quiet())

  it.each(["a-older", "b-older"] as const)("%s: every write goes to the repository of the acting student and only his rows change", async (order) => {
    for (const side of ["b", "a"] as const) {
      const c = { ...kaiCase(), world: { order } }
      expect(await violations(c, side, false), side).toEqual([])
    }
  })

  it.each(["a", "b"] as const)("positive control (%s): Kai writes exactly blob/tree/commit/branch/PR, all of them into the repository of the student", async (side) => {
    const c = kaiCase()
    let seen: { writes: string[]; kaiCalls: string[] } = { writes: [], kaiCalls: [] }
    const spy: Case = { ...c, run: async (db, user, w, s) => (seen = (await c.run(db, user, w, s)) as typeof seen) }
    expect(await violations(spy, side, false)).toEqual([])
    const full = `org/slotly-${side === "a" ? "alpha" : "bravo"}`
    const kinds = seen.writes.map((l) => l.split(" ")[0])
    expect(kinds).toEqual(["createBlob", "createBlob", "createBlob", "createBlob", "createTree", "createCommit", "createBranch", "createPull"])
    expect(new Set(seen.writes.map((l) => l.split(" ")[1]))).toEqual(new Set([full]))
    expect(new Set(seen.kaiCalls.map((l) => l.split(" ")[1]))).toEqual(new Set([full]))
  })

  // CANARY: the user filter of findActiveSprintRunForUser is off, B is handed A's run: red by a leak (the READS of A's rows in the journal).
  // The second guard (`run.user_id !== userId`) stops the reconcile before Kai, so no write happens here; the writes are covered by the DESTINATION CHECK below.
  it("CANARY - with the user filters off B's reconcile is handed A's run and reads A's rows, and the case is red by a leak", async () => {
    const found = await leaks(kaiCase(), "b", true)
    expect(found.length).toBeGreaterThan(0)
  })

  // The code has a second guard (`run.user_id !== userId`), so with the filter off the reconcile stops before Kai and the canary above is red by the READS of A's rows,
  // not by a write. This case removes both guards: B's reconcile gets A's run with B's user id, and the check of the DESTINATION must catch Kai's writes into A's repository.
  it("DESTINATION CHECK: a run of the other student handed to the reconcile makes Kai write into his repository, and the journal of the writes names it", async () => {
    const wrong = kaiCase((w, side) => (real) => ({
      ...real,
      findActiveSprintRunForUser: async (user: string) => {
        const run = await real.findActiveSprintRunForUser(idsOf(w, side === "a" ? "b" : "a").user)
        return run ? { ...run, user_id: user } : run
      },
    }))
    // Same spy as in the positive control: only the `writes` journal is asserted (the reads of `github` would name the repository without any write).
    let seen: { writes: string[] } = { writes: [] }
    const spy: Case = { ...wrong, run: async (db, user, w, s) => (seen = (await wrong.run(db, user, w, s)) as typeof seen) }
    await leaks(spy, "b", false)
    expect(seen.writes.length).toBeGreaterThan(0)
    expect(seen.writes.every((l) => l.endsWith("org/slotly-alpha"))).toBe(true)
  })

  it("MIS-WIRED STORE (the other user's row ids) is caught", async () => {
    const bad = kaiCase((w, side) => (real) => misrouted(real, swapOf(w, side)))
    expect((await leaks(bad, "b", false)).length).toBeGreaterThan(0)
  })
})
