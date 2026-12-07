import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, leaks, violations, type Case } from "./stubs/isolation-harness"
import { buildWorld, type Side } from "./stubs/two-users-world"
import { ctxOf, deletedViolations, deleteCase, deleteDeps, githubCalls, githubViolations, loginOf, prepareDeleteWorld, REPO_ID, unchanged } from "./stubs/delete-world"
import { deleteAccount } from "@/lib/account/delete-account"
import { sweepDeletions } from "@/lib/account/sweep"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

/**
 * RL-51, scenario 2: `deleteAccount` and the cron sweep on the REAL deletion store over the fake database, with the GitHub stub of tests/stubs/delete-world.ts
 * (both repositories, each with the access of BOTH students; events of both repositories and of a third). Deleting the acting student: the rows of that student
 * are gone and the repository is archived with that student's access removed (positive control); every row of every table of the other student, the repository
 * of the other student (access, archive flag), the template and the events of the other student's repository are as they were; GitHub was asked about
 * the acting student's repository (and the template, read only) and was told to remove the acting student's invitation and login only. Both orders of the runs,
 * both students as the one who deletes. Hostile: the login of the other student typed as the confirmation, a run that names the repository id of the other
 * student, the other student's access inside the acting student's repository, a failed first pass and a retry, an already deleted student.
 * MODELS, NOT PROOFS: the cascade of `auth.admin.deleteUser` and the rpc answers (tests/stubs/delete-world.ts); the SQL side is RL-52 and the smoke tests.
 * Covered: deleteAccount (confirm, retry, repeat), the sweep (`sweepDeletions`). Not covered: the paused GitHub, the budget of the cron, the start that is still running
 * (they return before any write; tests/account-delete.test.ts, tests/account-sweep.test.ts), `signOut`.
 */
const ok = (status: string) => ({ status })
const confirm = (side: Side) => ({ confirmLogin: loginOf(side) })
const finish = (w: Parameters<typeof deletedViolations>[0], side: Side) => [...deletedViolations(w, side), ...githubViolations(w, side)]
const identity = (w: Parameters<typeof deleteDeps>[0], side: Side) => (side === "a" ? w.A.user : w.B.user)

const DELETE_CASES: Case[] = [
  deleteCase("deleteAccount: the acting student with the typed login", {
    writes: "ticket_runs",
    scalar: { a: ok("deleted"), b: ok("deleted") },
    run: async (w, side) => deleteAccount(identity(w, side), confirm(side), deleteDeps(w).deps),
    check: finish,
  }),
  deleteCase("deleteAccount: a failed pass (GitHub 500 on the archive), then the retry without a login, then once more", {
    writes: "ticket_runs",
    scalar: { a: ["failed", "deleted", "deleted"], b: ["failed", "deleted", "deleted"] },
    run: async (w, side) => {
      ctxOf(w).failOn = { route: "PATCH /repos/{owner}/{repo}", repo: side === "a" ? "slotly-alpha" : "slotly-bravo", times: 1 }
      const { deps } = deleteDeps(w)
      const first = await deleteAccount(identity(w, side), confirm(side), deps)
      const retry = await deleteAccount(identity(w, side), {}, deps)
      const again = await deleteAccount(identity(w, side), {}, deps)
      return [first.status, retry.status, again.status]
    },
    check: finish,
  }),
  deleteCase("deleteAccount: the login of the other student typed as the confirmation", {
    refuses: true,
    scalar: { a: ok("mismatch"), b: ok("mismatch") },
    run: async (w, side) => deleteAccount(identity(w, side), confirm(side === "a" ? "b" : "a"), deleteDeps(w).deps),
    check: (w) => [...(unchanged(w) ? [] : ["a table changed"]), ...(githubCalls(w).length === 0 ? [] : ["GitHub was called"])],
  }),
  deleteCase("deleteAccount: a run that names the repository id of the other student stops for the owner", {
    writes: "users",
    scalar: { a: ok("pending"), b: ok("pending") },
    noCanary: "the case moves a row of the acting user to the id of the other user's repository before the call; the canary would only make getUser throw",
    run: async (w, side) => {
      for (const r of w.fake.tables.sprint_runs) if (r.user_id === identity(w, side)) r.repo_id = REPO_ID[side === "a" ? "b" : "a"]
      return deleteAccount(identity(w, side), confirm(side), deleteDeps(w).deps)
    },
    check: (w, side) => [
      ...githubViolations(w, side).filter((v) => !v.startsWith("GitHub write")),
      ...(githubCalls(w).some((c) => c.route.startsWith("PATCH") || c.route.startsWith("DELETE")) ? ["GitHub was written to"] : []),
      ...(ctxOf(w).events.some((e) => e.repo === null) ? ["an event was blanked"] : []),
      ...(w.fake.tables.users.find((u) => u.id === identity(w, side))?.deletion_needs_owner_at ? [] : ["the owner mark is missing"]),
    ],
  }),
  deleteCase("deleteAccount: the auth user is gone already, the row of public.users is deleted by its id (deleteUserRow)", {
    writes: "users",
    scalar: { a: ok("deleted"), b: ok("deleted") },
    run: async (w, side) => deleteAccount(identity(w, side), confirm(side), deleteDeps(w, {}, true).deps),
    check: (w, side) => [
      ...githubViolations(w, side),
      ...(w.rowsOf(side).users.length === 0 ? [] : ["the users row of the acting student is left"]),
      ...(w.rowsOf(side).sprint_runs.length > 0 ? [] : ["without the cascade model the other rows stay (the cascade itself is the database's)"]),
    ],
  }),
  deleteCase("sweepDeletions: only the student with the confirmed mark is deleted", {
    writes: "ticket_runs",
    marked: undefined,
    scalar: { a: { checked: 1, deleted: 1 }, b: { checked: 1, deleted: 1 } },
    run: async (w, side) => {
      // the acting student's mark is set after the world is prepared (the mark is older than the cron's 10 minutes)
      const user = w.fake.tables.users.find((u) => u.id === identity(w, side))
      if (user) user.deletion_started_at = "2026-01-01T00:00:00.000Z"
      const { store, deps } = deleteDeps(w)
      const counts = await sweepDeletions({ store, deleteDeps: (canUnarchive, hasTime) => ({ ...deps, canUnarchive, hasTime }), isPaused: async () => false })
      return { checked: counts.checked, deleted: counts.deleted }
    },
    check: finish,
  }),
]

const orders = ["a-older", "b-older"] as const

describe("deleteAccount and the deletion sweep on the real store, two students (RL-51)", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
  })

  it.each(orders.flatMap((order) => DELETE_CASES.map((c) => [`${c.name} [${order}]`, { ...c, world: { order } }] as const)))("%s: only the acting student's data goes", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  // CANARY: with the user filters off the first read (getUser) matches both students; the case is red only by a leak (`leaks`: the reads or writes reach the other student); a thrown error or a failed check is not counted.
  // Limit: the canary goes red from that FIRST read, the same way for every case. It shows the sensitivity of the stand, not that the later reads and writes depend on the filter (the ordinary test above catches those through the journal).
  it.each(DELETE_CASES.filter((c) => c.noCanary === undefined).map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the case is red", async (_name, c) => {
    expect((await leaks(c, "b", true)).length).toBeGreaterThan(0)
  })

  it("the cron deletes two students in one pass, each from its own repository", async () => {
    const w = buildWorld()
    prepareDeleteWorld(w, { marked: ["a", "b"] })
    env.admin = w.fake
    const { store, deps } = deleteDeps(w)
    const counts = await sweepDeletions({ store, deleteDeps: (canUnarchive, hasTime) => ({ ...deps, canUnarchive, hasTime }), isPaused: async () => false })
    expect(counts).toMatchObject({ checked: 2, deleted: 2, failed: 0 })
    expect(w.fake.tables.users).toEqual([])
    const archived = ctxOf(w).repos.map((r) => [r.name, r.archived])
    expect(archived).toEqual([["slotly-alpha", true], ["slotly-bravo", true], ["slotly-template", false]])
    // every write names the repository of the student whose pass it was: A removed 1001 / invitation 11 from alpha only, B removed 1002 / 21 from bravo only
    const writes = githubCalls(w).filter((c) => c.route.startsWith("DELETE"))
    expect(writes.map((c) => [c.p.repo, c.p.username ?? c.p.invitation_id]).sort()).toEqual([
      ["slotly-alpha", "alphalogin"], ["slotly-alpha", 11], ["slotly-bravo", "bravologin"], ["slotly-bravo", 21],
    ].sort())
  })

  it("a student whose rows are already gone: the repeat of the deletion touches nothing", async () => {
    const w = buildWorld()
    prepareDeleteWorld(w)
    env.admin = w.fake
    const { deps } = deleteDeps(w)
    await deleteAccount(w.B.user, confirm("b"), deps)
    const before = JSON.stringify([w.fake.tables, ctxOf(w).repos])
    const calls = githubCalls(w).length
    expect((await deleteAccount(w.B.user, {}, deps)).status).toBe("deleted")
    expect(JSON.stringify([w.fake.tables, ctxOf(w).repos])).toBe(before)
    expect(githubCalls(w)).toHaveLength(calls)
  })
})
