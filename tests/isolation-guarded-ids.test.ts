import { describe, expect, it, vi } from "vitest"
import { env, violations, type Case } from "./stubs/isolation-harness"
import { DIFF_HASH, HEAD } from "./stubs/two-users-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))

import { createSupabaseChatStore } from "@/lib/chat/store"
import { createTicketStatusStore } from "@/lib/dashboard/ticket-status-store"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"

/**
 * RL-50: the functions that read by an id taken from the user's own rows (a ticket run id) and now ALSO filter by user. Each is called as B
 * with the id of A's ticket run (the id that a refactored entry point could hand over by mistake): the answer is empty, and no row of A is
 * matched (the journal of the fake). The CANARY switches the filter by user off in the fake: the same call then reaches A's rows, so the
 * case must fail - otherwise the filter would be decoration. The "own id" cases below are the positive controls (the same call with the
 * ticket run of the acting user returns the user's own data); the canary cannot change their answer.
 */
const other = (side: "a" | "b", w: { A: { tr: string[]; run: string | null }; B: { tr: string[]; run: string | null } }) => (side === "b" ? w.A : w.B)
const mine = (side: "a" | "b", w: { A: { tr: string[]; run: string | null }; B: { tr: string[]; run: string | null } }) => (side === "b" ? w.B : w.A)

/** The reserved chat call of the world is stale (2020): make it fresh, so that "a call in flight" is true for its owner. */
const freshReservation = (w: { fake: { tables: Record<string, Record<string, unknown>[]> } }) => {
  for (const r of w.fake.tables.ai_calls) if (r.status === "reserved") r.created_at = new Date().toISOString()
}
/** A's review of the first ticket run is also a paid error (so that findPaidError has a row of A to find). */
const paidErrorOfA = (w: { A: { review: string | null }; fake: { tables: Record<string, Record<string, unknown>[]> } }) => {
  const r = w.fake.tables.reviews.find((x) => x.id === w.A.review)
  if (r) Object.assign(r, { ai_outcome: "error", ai_call_id: "call-x" })
}

export const GUARDED_CASES: Case[] = [
  // chat
  { name: "chat store: listHistory (ticket run id of the other user as hostile input)", refuses: true, run: (db, u, w, side) => createSupabaseChatStore(db as never).listHistory(u, other(side, w).tr[1], 50), scalar: { a: [], b: [] } },
  { name: "chat store: listHistory (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseChatStore(db as never).listHistory(u, mine(side, w).tr[1], 50) },
  { name: "chat store: usedMessages (ticket run id of the other user as hostile input)", refuses: true, run: (db, u, w, side) => createSupabaseChatStore(db as never).usedMessages(u, other(side, w).tr[1]), scalar: { a: 0, b: 0 } },
  { name: "chat store: usedMessages (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseChatStore(db as never).usedMessages(u, mine(side, w).tr[1]), scalar: { a: 4, b: 1 } },
  { name: "chat store: hasChatInFlight (ticket run id of the other user as hostile input)", refuses: true, prep: freshReservation, run: (db, u, w, side) => createSupabaseChatStore(db as never).hasChatInFlight(u, other(side, w).tr[1]), scalar: { a: false, b: false } },
  { name: "chat store: hasChatInFlight (own ticket run)", noCanary: "the id of the own run alone decides", prep: freshReservation, run: (db, u, w, side) => createSupabaseChatStore(db as never).hasChatInFlight(u, mine(side, w).tr[1]), scalar: { a: true, b: true } },
  { name: "chat store: recentTestRuns (ticket run id of the other user as hostile input)", refuses: true, run: (db, u, w, side) => createSupabaseChatStore(db as never).recentTestRuns(u, other(side, w).tr[1], 10), scalar: { a: [], b: [] } },
  { name: "chat store: recentTestRuns (own ticket run)", noCanary: "the id of the own run alone decides", run: async (db, u, w, side) => (await createSupabaseChatStore(db as never).recentTestRuns(u, mine(side, w).tr[1], 10)).length, scalar: { a: 4, b: 2 } },
  // reviews: the screens
  { name: "review store: findForHead (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).findForHead(u, other(side, w).tr[0], HEAD[0])) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "review store: findForHead (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseReviewStore(db as never).findForHead(u, mine(side, w).tr[0], HEAD[0]) },
  { name: "review store: listEarlierAnalyses (ticket run id of the other user as hostile input)", refuses: true, run: (db, u, w, side) => createSupabaseReviewStore(db as never).listEarlierAnalyses(u, other(side, w).tr[0], [], 10), scalar: { a: [], b: [] } },
  { name: "review store: listEarlierAnalyses (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseReviewStore(db as never).listEarlierAnalyses(u, mine(side, w).tr[0], [], 10) },
  { name: "status endpoint store: reviewStateForHead (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createTicketStatusStore(db as never).reviewStateForHead(u, other(side, w).tr[0], HEAD[0]))?.kind ?? "none", scalar: { a: "none", b: "none" } },
  { name: "status endpoint store: reviewStateForHead (own ticket run)", noCanary: "the id of the own run alone decides", run: async (db, u, w, side) => (await createTicketStatusStore(db as never).reviewStateForHead(u, mine(side, w).tr[0], HEAD[0]))?.kind ?? "none", scalar: { a: "approved", b: "approved" } },
  // reviews: the worker (the user id comes from the review row it claimed)
  { name: "review store: findReusable (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).findReusable(u, other(side, w).tr[0], DIFF_HASH, "none")) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "review store: findReusable (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseReviewStore(db as never).findReusable(u, mine(side, w).tr[0], DIFF_HASH, "none") },
  { name: "review store: findPaidError (ticket run id of the other user as hostile input)", refuses: true, prep: paidErrorOfA, run: (db, u, w, side) => createSupabaseReviewStore(db as never).findPaidError(u, other(side, w).tr[0], DIFF_HASH, "none"), scalar: { a: false, b: false } },
  { name: "review store: findPaidError (own ticket run)", noCanary: "the id of the own run alone decides", prep: paidErrorOfA, run: (db, u, w, side) => createSupabaseReviewStore(db as never).findPaidError(u, mine(side, w).tr[0], DIFF_HASH, "none"), scalar: { a: true, b: false } },
  { name: "review store: findPreviousAnalysis (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).findPreviousAnalysis(u, other(side, w).tr[0], "none")) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "review store: findPreviousAnalysis (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseReviewStore(db as never).findPreviousAnalysis(u, mine(side, w).tr[0], "none") },
  { name: "review store: loadTicket (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).loadTicket(u, other(side, w).tr[1])) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "review store: loadTicket (own ticket run)", noCanary: "the id of the own run alone decides", run: (db, u, w, side) => createSupabaseReviewStore(db as never).loadTicket(u, mine(side, w).tr[1]) },
  { name: "review store: loadTicketContent (ticket run id of the other user as hostile input)", refuses: true, run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).loadTicketContent(u, other(side, w).tr[1])) ?? "none", scalar: { a: "none", b: "none" } },
  { name: "review store: loadTicketContent (own ticket run)", noCanary: "the id of the own run alone decides", run: async (db, u, w, side) => (await createSupabaseReviewStore(db as never).loadTicketContent(u, mine(side, w).tr[1]))?.code, scalar: { a: "SLOT-102", b: "SLOT-102" } },
]

describe("RL-50: reads by a ticket run id also filter by user", () => {
  it.each(GUARDED_CASES.map((c) => [c.name, c] as const))("%s: only own rows, nothing of the other user", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  it.each(GUARDED_CASES.filter((c) => c.noCanary === undefined).map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the assertions fail", async (_name, c) => {
    const found = (await violations(c, "b", true)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:"))
    expect(found.length).toBeGreaterThan(0)
  })

  it("every hostile case has an own-id twin (the positive control)", () => {
    const hostile = GUARDED_CASES.filter((c) => c.refuses === true).map((c) => c.name.replace("ticket run id of the other user as hostile input", "own ticket run"))
    expect(hostile.filter((n) => !GUARDED_CASES.some((c) => c.name === n))).toEqual([])
  })
})
