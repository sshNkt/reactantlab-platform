import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, violations, type Case } from "./stubs/isolation-harness"
import { buildWorld } from "./stubs/two-users-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))
vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }))
// GitHub is a stub: the repository is created at once, the invitation answers 201 (a pending invitation)
vi.mock("@/lib/github/server", () => ({
  getInstallationClient: () => Promise.reject(new Error("no GitHub in this test")),
  getRepo: async () => null,
  generateFromTemplate: async () => ({ repo: { id: 555, template_repository: null }, created: true }),
  waitForBranch: async () => true,
  protectMain: async () => undefined,
  inviteCollaborator: async () => ({ httpStatus: 201 }),
}))

import { createSupabaseChatStore } from "@/lib/chat/store"
import { offerHelpAfterSecondRed, TWO_RED_RUNS_KEY } from "@/lib/chat/red-run"
import { ensureStandupsForRun } from "@/lib/dashboard/load-sprint"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { startProject } from "@/lib/projects/start-project"
import { logUnlessRunGone } from "@/lib/account/user-gone-server"
import { DbError } from "@/lib/tickets/errors"

/**
 * RL-39: the functions that write by a run id which comes from the user's own rows (the "id-only" places; RL-50 added the user filter to completeRun and the chat reads). Each is called as A and as B through the entry that hands the id over, with the other user's rows deep-compared before and after. The
 * canary cannot redden them (there is no user filter to switch off): the proof is the journal of the fake (every row matched is the acting user's)
 * and the comparison of the rows of the other user.
 */
const NO_FILTER = "the id is the acting user's own, the answer does not depend on the user filter; the hostile twin of the case is in tests/isolation-guarded-ids.test.ts or below"

const WRITER_CASES: Case[] = [
  {
    name: "ensureStandupsForRun (standups of the sprint run of the acting user)",
    writes: "standups",
    noCanary: NO_FILTER,
    prep: (w) => {
      // both users need a standup for the ticket in review: it is written for the acting user only
      w.fake.tables.standups = w.fake.tables.standups.filter((s) => s.ticket_run_id !== w.A.tr[1] && s.ticket_run_id !== w.B.tr[1])
      for (const t of w.fake.tables.tickets) t.standup_skeleton = { ana: "Hello {name} on {ticket}" }
    },
    run: async (_db, _u, w, side) => ensureStandupsForRun((side === "b" ? w.B : w.A).run ?? ""),
  },
  {
    name: "offerHelpAfterSecondRed (two red runs of the own ticket run)",
    writes: "chat_messages",
    noCanary: NO_FILTER,
    prep: (w) => {
      for (const [side, ids] of [["a", w.A], ["b", w.B]] as const)
        ["2027-01-12T11:00:00.000Z", "2027-01-12T12:00:00.000Z"].forEach((at, i) =>
          w.fake.tables.activity.push({ id: `${side.repeat(8)}-0000-4000-8000-${"f".repeat(7)}${i}`, user_id: ids.user, sprint_run_id: ids.run, ticket_run_id: ids.tr[1], kind: "tests_result", memory_id: null, url: null, dedupe_key: null, created_at: at, params: { passed: 0, total: 2, status: "failed" } }),
        )
    },
    run: (db, u, w, side) => offerHelpAfterSecondRed(createSupabaseChatStore(db as never), (side === "b" ? w.B : w.A).tr[1], u),
    scalar: { a: true, b: true },
  },
  {
    name: "completeRun (the run reserved for the acting user)",
    writes: "sprint_runs",
    noCanary: NO_FILTER,
    prep: (w) => w.fake.tables.sprint_runs.forEach((r) => ((r.repo_id = null), (r.invite_status = "pending"))),
    run: (db, u, w, side) => createSupabaseStartStore(db as never).completeRun(u, (side === "b" ? w.B : w.A).run ?? "", { repo_id: 555, invite_status: "accepted", invited_at: "2027-01-13T00:00:00.000Z" }),
  },
  {
    name: "completeRun (run of the other user as hostile input)",
    refuses: true,
    prep: (w) => w.fake.tables.sprint_runs.forEach((r) => ((r.repo_id = null), (r.invite_status = "pending"))),
    run: async (db, u, w, side) =>
      createSupabaseStartStore(db as never)
        .completeRun(u, (side === "b" ? w.A : w.B).run ?? "", { repo_id: 555, invite_status: "accepted", invited_at: "2027-01-13T00:00:00.000Z" })
        .then(() => "changed", () => "refused"),
    scalar: { a: "refused", b: "refused" },
  },
  {
    // B has no run: startProject reserves one (reserveRun) and completes it (completeRun); A has a finished setup and gets her own run back.
    name: "startProject (reserveRun and completeRun for the acting user)",
    world: { b: "none" },
    writes: undefined,
    noCanary: NO_FILTER,
    run: async (db, u) => startProject(u, { store: createSupabaseStartStore(db as never), getGh: async () => ({}) as never, org: "org", waitForMain: async () => true, randomSuffix: () => "abcd" }),
  },
]

describe("writes by a run id of the user's own rows", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "info").mockImplementation(() => undefined)
  })

  it.each(WRITER_CASES.map((c) => [c.name, c] as const))("%s: only the own rows, nothing of the other user", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  it.each(WRITER_CASES.filter((c) => c.noCanary === undefined).map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the assertions fail", async (_name, c) => {
    expect((await violations(c, "b", true)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:")).length).toBeGreaterThan(0)
  })

  it("ensureStandupsForRun as B: one standup and one feed line, both B's; A still has none", async () => {
    const c = WRITER_CASES[0]
    const w = buildWorld(c.world)
    c.prep?.(w)
    env.admin = w.fake
    await ensureStandupsForRun(w.B.run ?? "")
    const made = w.fake.tables.standups.filter((s) => s.ticket_run_id === w.B.tr[1] || s.ticket_run_id === w.A.tr[1])
    expect(made.map((s) => [s.user_id, s.ticket_run_id])).toEqual([[w.B.user, w.B.tr[1]]])
    expect(JSON.stringify(made[0].lines)).toContain("Hello bravologin on SLOT-102")
    const lines = w.fake.tables.activity.filter((a) => a.kind === "standup_posted")
    expect(lines.map((a) => [a.user_id, a.ticket_run_id])).toEqual([[w.B.user, w.B.tr[1]]])
  })

  it("offerHelpAfterSecondRed as B reads only B's runs and writes Kai's note for B, once", async () => {
    const c = WRITER_CASES[1]
    const w = buildWorld()
    c.prep?.(w)
    env.admin = w.fake
    const store = createSupabaseChatStore(w.fake.client as never)
    w.fake.clearJournal()
    expect(await offerHelpAfterSecondRed(store, w.B.tr[1], w.B.user)).toBe(true)
    expect(await offerHelpAfterSecondRed(store, w.B.tr[1], w.B.user)).toBe(false)
    for (const e of w.fake.journal) for (const r of e.matched) expect(r.user_id).toBe(w.B.user)
    const notes = w.fake.tables.chat_messages.filter((m) => m.dedupe_key === TWO_RED_RUNS_KEY)
    expect(notes.map((m) => [m.user_id, m.ticket_run_id, m.role])).toEqual([[w.B.user, w.B.tr[1], "kai"]])
  })

  it("startProject for B (no run yet) creates one run for B, with B's repo name, and leaves A's run alone", async () => {
    const w = buildWorld({ b: "none" })
    env.admin = w.fake
    const before = w.rowsOf("a")
    const out = await startProject(w.B.user, { store: createSupabaseStartStore(w.fake.client as never), getGh: async () => ({}) as never, org: "org", waitForMain: async () => true })
    expect(out.ok).toBe(true)
    const mine = w.fake.tables.sprint_runs.filter((r) => r.user_id === w.B.user)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ repo: "org/slotly-bravologin", repo_id: 555, invite_status: "pending" })
    expect(w.rowsOf("a")).toEqual(before)
  })

  it("logUnlessRunGone(B's run): the decision depends on B's own user row only (A marked, B live: not gone; B marked: gone)", async () => {
    const w = buildWorld()
    env.admin = w.fake
    const gone = new DbError("sprint_runs insert", "fk", "23503")
    const mark = (id: string) => w.fake.tables.users.forEach((u) => { if (u.id === id) u.deletion_started_at = "2027-01-13T00:00:00.000Z" })
    mark(w.A.user)
    w.fake.clearJournal()
    expect(await logUnlessRunGone(gone, w.B.run ?? "", "test")).toBe(false)
    mark(w.B.user)
    expect(await logUnlessRunGone(gone, w.B.run ?? "", "test")).toBe(true)
    for (const e of w.fake.journal) for (const r of e.matched) expect(e.table === "users" ? r.id : r.user_id).toBe(w.B.user)
  })
})
