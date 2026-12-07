import { describe, expect, it, vi } from "vitest"
import { env, leaks, violations, type Case } from "./stubs/isolation-harness"
import { C } from "./stubs/two-users-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))
// the GitHub side of a screen is never reached by a read; the modules are only loaded
vi.mock("@/lib/github/server", () => ({ getInstallationClient: () => Promise.reject(new Error("no GitHub in a read test")) }))

import { createSupabaseDeletionStore } from "@/lib/account/store"
import { isUserGone } from "@/lib/account/user-gone"
import { createSupabaseChatStore } from "@/lib/chat/store"
import { loadChatView } from "@/lib/chat/load"
import { currentTicket, loadActivity, loadSprintView } from "@/lib/dashboard/load-sprint"
import { createTicketStatusStore } from "@/lib/dashboard/ticket-status-store"
import { syncProfile } from "@/lib/auth/sync-profile"
import { loadMemoryBlock } from "@/lib/memory/load"
import { createSupabaseMemoryStore, deleteNote, loadActiveNotes } from "@/lib/memory/store"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { countQuestions, countRedRuns, loadBlockedRuns } from "@/lib/retro/facts"
import { loadRetro } from "@/lib/retro/load"
import { createSupabaseRetroStore } from "@/lib/retro/store"
import { currentReview, loadReviewScreen } from "@/lib/reviews/read"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
import { loadStandups, markStandupsRead } from "@/lib/standup/store"
import { recordRead } from "@/lib/tickets/read"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

/**
 * RL-39: every read and write of a student's data that is filtered BY USER. For each case the acting user is B (the world has A's rows
 * next to B's, with the same natural keys). The test asserts, by the journal of the fake, that every row the query matched is B's, that
 * the result holds no marker or id of A, that counters equal B's value, that A's rows are unchanged after a write, and (positive control)
 * that the same call as A returns A's data. Then the CANARY: with the user filters switched off in the fake the same assertions MUST
 * fail - otherwise the case would prove nothing.
 * The queries that are filtered only by an id derived from the user's own rows are listed in tests/isolation-guard.test.ts (ID_ONLY) and are
 * covered here through their entry points (the "screen" cases below).
 * What the browser-side RLS does is proved by supabase/tests/rl39_isolation_smoke.sql, not here.
 */
const bothRuns = (w: { A: { tr: string[] }; B: { tr: string[] } }): string[] => [...w.A.tr, ...w.B.tr]
const toObject = (m: Map<string, number>) => Object.fromEntries(m)

/** The screen of the ticket the user works on: the ticket, its chat and its review, the way app/app/ticket/page.tsx loads them. */
async function ticketScreen(db: never, user: string, code: string | null) {
  const view = await loadSprintView(user)
  const ticket = view?.tickets.find((t) => t.code === code) ?? (view ? currentTicket(view.tickets) : null)
  if (!view || !ticket) return null
  const store = createSupabaseReviewStore(db)
  return { ticket, chat: await loadChatView(createSupabaseChatStore(db), user, ticket.id), review: await loadReviewScreen(store, user, ticket), current: await currentReview(store, user, ticket) }
}

export const READ_CASES: Case[] = [
  { name: "findActiveSprintRunForUser", run: (db, u) => createSupabaseTicketStore(db as never).findActiveSprintRunForUser(u) },
  { name: "loadSprintView (active sprint)", run: (_db, u) => loadSprintView(u) },
  { name: "loadSprintView (finished sprint: last completed run)", world: { a: "finished", b: "finished" }, run: (_db, u) => loadSprintView(u) },
  { name: "loadSprintView (B has no run: nothing, not the run of A)", world: { b: "none" }, run: async (_db, u) => (await loadSprintView(u))?.tickets.length ?? 0, scalar: { a: 3, b: 0 } },
  { name: "screen Ticket: current ticket, chat and review", run: (db, u) => ticketScreen(db as never, u, null) },
  { name: "screen Ticket: ?ticket=<code that both users have>", run: (db, u) => ticketScreen(db as never, u, "SLOT-102") },
  { name: "loadActivity (feed with the notes of memory)", run: (_db, u) => loadActivity(u, 50) },
  { name: "loadStandups", run: (db, u) => loadStandups(u, db as never) },
  { name: "markStandupsRead", writes: "standups", run: (db, u) => markStandupsRead(u, new Date("2027-01-13T00:00:00Z"), db as never) },
  { name: "loadActiveNotes", run: (db, u) => loadActiveNotes(u, db as never) },
  { name: "deleteNote (note id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await deleteNote(u, (side === "b" ? w.A : w.B).notes.live[0], db as never)) ? "deleted" : "kept" },
  { name: "deleteNote (own note)", writes: "memories", noCanary: "the id of the own note alone decides", run: async (db, u, w, side) => (await deleteNote(u, (side === "b" ? w.B : w.A).notes.live[0], db as never)) ? "deleted" : "kept", scalar: { a: "deleted", b: "deleted" } },
  { name: "loadMemoryBlock (the notes in the prompt of Kai)", run: (_db, u) => loadMemoryBlock("kai", u) },
  { name: "memory store: loadHistory", run: (db, u) => createSupabaseMemoryStore(db as never).loadHistory(u) },
  { name: "memory store: listAll", run: (db, u) => createSupabaseMemoryStore(db as never).listAll(u) },
  { name: "retro facts: countQuestions", run: (db, u, w) => countQuestions(db as never, u, bothRuns(w)), scalar: { a: 4, b: 1 } },
  { name: "retro facts: countRedRuns", run: async (db, u, w) => toObject(await countRedRuns(db as never, u, bothRuns(w))), scalar: (w) => ({ a: { [w.A.tr[1]]: 3 }, b: { [w.B.tr[1]]: 1 } }) },
  { name: "retro facts: loadBlockedRuns", run: async (db, u, w) => [...(await loadBlockedRuns(db as never, u, bothRuns(w)))], scalar: (w) => ({ a: [w.A.tr[1]], b: [w.B.tr[1]] }) },
  { name: "screen Retro: loadRetro", world: { a: "finished", b: "finished" }, run: (_db, u) => loadRetro(u) },
  { name: "retro store: lastFinishedRun", world: { a: "finished", b: "finished" }, run: (db, u) => createSupabaseRetroStore(db as never).lastFinishedRun(u) },
  { name: "start store: getUser", run: (db, u) => createSupabaseStartStore(db as never).getUser(u) },
  { name: "start store: findRun", run: (db, u) => createSupabaseStartStore(db as never).findRun(u, C.sprint1) },
  { name: "start store: setInviteStatus (repo id of the other user as hostile input)", refuses: true, run: (db, u, w, side) => createSupabaseStartStore(db as never).setInviteStatus(u, side === "b" ? 101 : 102, "expired") },
  { name: "start store: setInviteStatus (own repo)", writes: "sprint_runs", noCanary: "the repo id of the own run alone decides", run: (db, u, _w, side) => createSupabaseStartStore(db as never).setInviteStatus(u, side === "b" ? 102 : 101, "expired") },
  { name: "start store: touchInviteChecked (repo id of the other user)", refuses: true, run: (db, u, _w, side) => createSupabaseStartStore(db as never).touchInviteChecked(u, side === "b" ? 101 : 102, "2027-02-01T00:00:00Z") },
  { name: "recordRead (code that both users have)", writes: "ticket_runs", prep: (w) => w.fake.tables.ticket_runs.forEach((r) => (r.read_at = null)), run: (_db, u) => recordRead(u, "SLOT-102", new Date("2027-01-13T00:00:00Z")) },
  { name: "status endpoint store: findTicketRun", run: (db, u) => createTicketStatusStore(db as never).findTicketRun(u, "SLOT-102") },
  { name: "status endpoint store: findTicketRun (finished sprint: last completed run)", world: { a: "finished", b: "finished" }, run: (db, u) => createTicketStatusStore(db as never).findTicketRun(u, "SLOT-102") },
  { name: "chat store: getTicket (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseChatStore(db as never).getTicket(u, (side === "b" ? w.A : w.B).tr[1])) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "chat store: getTicket (own run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseChatStore(db as never).getTicket(u, (side === "b" ? w.B : w.A).tr[1]) },
  { name: "account store: getUser", run: (db, u) => createSupabaseDeletionStore(db as never).getUser(u) },
  { name: "account store: listRuns", run: (db, u) => createSupabaseDeletionStore(db as never).listRuns(u) },
  { name: "account store: markStarted", writes: "users", run: (db, u) => createSupabaseDeletionStore(db as never).markStarted(u) },
  { name: "account store: markNeedsOwner", writes: "users", run: (db, u) => createSupabaseDeletionStore(db as never).markNeedsOwner(u) },
  { name: "account store: deleteUserRow", writes: "users", run: (db, u) => createSupabaseDeletionStore(db as never).deleteUserRow(u) },
  { name: "account store: claim (rpc users_claim_deletion)", rpc: "users_claim_deletion", noCanary: "the user id is an argument of the SQL function (the harness checks p_user_id); what the SQL does is proved by the smoke tests", run: (db, u) => createSupabaseDeletionStore(db as never).claim(u, 60), scalar: { a: "2027-01-13T00:00:00.000Z", b: "2027-01-13T00:00:00.000Z" } },
  { name: "account store: release (rpc users_release_deletion)", rpc: "users_release_deletion", noCanary: "the user id is an argument of the SQL function (the harness checks p_user_id); what the SQL does is proved by the smoke tests", run: async (db, u) => (await createSupabaseDeletionStore(db as never).release(u, "2027-01-13T00:00:00.000Z", 60)) ?? "released", scalar: { a: "released", b: "released" } },
  { name: "memory store: upsert (rpc upsert_memory)", rpc: "upsert_memory", noCanary: "the user id is an argument of the SQL function (the harness checks p_user_id); what the SQL does is proved by the smoke tests", run: (db, u, w, side) => createSupabaseMemoryStore(db as never).upsert({ userId: u, sprintRunId: (side === "b" ? w.B : w.A).run ?? "", note: { persona: "kai", topic: "topic9", kind: "work_on", note: "plain note", source: "chat:x", ticketRunId: null } as never }), scalar: { a: "inserted", b: "inserted" } },
  { name: "isUserGone (both users are live: false for each)", noCanary: "the answer is a boolean; without the filter maybeSingle fails on two rows and the answer is the same false", run: (db, u) => isUserGone(db as never, u), scalar: { a: false, b: false } },
  { name: "isUserGone (only B is marked: true only for B)", prep: (w) => w.fake.tables.users.forEach((r) => { if (r.id === w.B.user) r.deletion_started_at = "2027-01-13T00:00:00.000Z" }), run: (db, u) => isUserGone(db as never, u), scalar: { a: false, b: true } },
]

describe("isolation of the reads and writes filtered by user", () => {
  it.each(READ_CASES.map((c) => [c.name, c] as const))("%s: B and A each see and change only their own", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  // A case may say why the canary cannot redden it (`noCanary`): its answer comes from an id of the user's own rows, or is a boolean.
  it.each(READ_CASES.filter((c) => c.noCanary === undefined).map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the assertions fail", async (_name, c) => {
    // a case that merely throws without the filters is not reddened by a leak: the exception is not counted
    const found = (await violations(c, "b", true)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:"))
    expect(found.length).toBeGreaterThan(0)
  })

  // Sign-in looks the profile up BY GITHUB ID (the identity of the OAuth account), so its select legitimately reads a row that is not the
  // signer's own: it is not a "filter by user" case. What matters: a profile that claims another user's github id is refused and nothing changes.
  it("syncProfile: a profile with the github id of the other user is refused and changes nothing", async () => {
    const { buildWorld } = await import("./stubs/two-users-world")
    const w = buildWorld()
    const before = w.fake.snapshot()
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const out = await syncProfile(w.fake.client as never, { id: w.B.user, github_id: 1001, github_login: "intruder", email: null, avatar_url: null } as never)
    logged.mockRestore()
    expect(out).toBe("failed")
    expect(w.fake.snapshot()).toEqual(before)
  })

  // RL-55: the finished-sprint case above is protected twice (the user filter of the sprint choice AND of ticket_runs), so its canary, which
  // switches off all filters, would stay red even if the filter in lastFinishedRunId were lost. This case switches the filter off ONLY in
  // the sprint_runs query: a leak then shows as a read of the other student's sprint_runs row in the journal.
  it("findTicketRun (finished sprint): CANARY on the sprint_runs filter alone shows a real leak of the other student's run", async () => {
    const c: Case = { name: "sprint choice", world: { a: "finished", b: "finished" }, canaryTables: ["sprint_runs"], run: (db, u) => createTicketStatusStore(db as never).findTicketRun(u, "SLOT-102") }
    expect(await violations(c, "b", false)).toEqual([])
    const found = await leaks(c, "b", true)
    expect(found.some((v) => v.startsWith("journal: select sprint_runs matched a row of the other user"))).toBe(true)
  })

  it("the cases without a canary are few, each with a reason", () => {
    const skipped = READ_CASES.filter((c) => c.noCanary !== undefined)
    expect(skipped.map((c) => c.name)).toHaveLength(7)
    for (const c of skipped) expect((c.noCanary ?? "").length).toBeGreaterThan(10)
  })
})
