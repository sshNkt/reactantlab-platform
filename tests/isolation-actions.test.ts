import { beforeEach, describe, expect, it, vi } from "vitest"
import { env, violations, type Case } from "./stubs/isolation-harness"
import { buildWorld, type World } from "./stubs/two-users-world"

const ai = vi.hoisted(() => ({ calls: [] as unknown[] }))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))
// the session client reads the profile row (gate); the rows come from the same fake
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: env.sessionUser ? { id: env.sessionUser } : null } }) },
    from: (t: string) => env.admin?.client.from(t),
  }),
}))
vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }))
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
  unstable_rethrow: (e: unknown) => {
    throw e
  },
}))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: () => Promise.reject(new Error("no GitHub")), getOrg: () => "org" }))
vi.mock("@/lib/chat/enabled", () => ({ chatEnabled: () => true }))
vi.mock("@/lib/ai/call-ai", () => ({
  callAi: async (params: unknown) => {
    ai.calls.push(params)
    return { kind: "ok", text: "Kai says hello", callId: "call1", provider: "anthropic" }
  },
}))

import { GET } from "@/app/api/ticket-status/route"
import { markTicketReadAction } from "@/app/app/actions"
import { retroFeedbackAction, startNextSprintAction } from "@/app/app/retro/actions"
import { markStandupReadAction } from "@/app/app/standup/actions"
import { deleteMemoryNoteAction } from "@/app/app/team/actions"
import { sendKaiMessageAction } from "@/app/app/ticket/actions"

/**
 * RL-39: the entries that take an id or a code from the browser, called by B with the ids of A. For each: the answer is a refusal, the
 * rows of A are deep-equal before and after (the harness takes the snapshot), nothing is written for A, and the journal of the fake has no row
 * of A. Actions without input from the browser (startNextSprintAction, markStandupReadAction) write only the rows of the user of the session.
 */
const retro = (id: string, intent = "skip") => {
  const form = new FormData()
  form.set("intent", intent)
  form.set("sprintRunId", id)
  return form
}

const ACTION_CASES: Case[] = [
  {
    name: "sendKaiMessageAction (ticket run of the other user as hostile input)",
    refuses: true,
    run: async (_db, _u, w, side) => (await sendKaiMessageAction((side === "b" ? w.A : w.B).tr[1], "AttackQuestion")).status,
    scalar: { a: "refused", b: "refused" },
  },
  { name: "sendKaiMessageAction (own ticket run)", writes: "chat_messages", noCanary: "the id of the own run alone decides", run: async (_db, _u, w, side) => (await sendKaiMessageAction((side === "b" ? w.B : w.A).tr[1], "OwnQuestion")).status, scalar: { a: "ok", b: "ok" } },
  { name: "deleteMemoryNoteAction (note of the other user as hostile input)", refuses: true, run: async (_db, _u, w, side) => (await deleteMemoryNoteAction((side === "b" ? w.A : w.B).notes.live[0])).ok },
  { name: "retroFeedbackAction (finished sprint run of the other user as hostile input)", refuses: true, noCanary: "the owner is compared in the code (lib/retro/feedback.ts), not filtered in the query", readsForeign: "getRun reads the run by id; saveRetroFeedback compares the owner (RL-50 will add the user filter)", world: { a: "finished", b: "finished" }, prep: (w) => (w.fake.tables.retro_feedback = []), run: async (_db, _u, w, side) => (await retroFeedbackAction({ status: "idle" }, retro((side === "b" ? w.A : w.B).run ?? ""))).status, scalar: { a: "error", b: "error" } },
  { name: "retroFeedbackAction (own finished sprint run)", writes: "retro_feedback", noCanary: "the owner is compared in the code", world: { a: "finished", b: "finished" }, prep: (w) => (w.fake.tables.retro_feedback = []), run: async (_db, _u, w, side) => (await retroFeedbackAction({ status: "idle" }, retro((side === "b" ? w.B : w.A).run ?? ""))).status, scalar: { a: "done", b: "done" } },
  { name: "markTicketReadAction (a code that both users have)", writes: "ticket_runs", prep: (w) => w.fake.tables.ticket_runs.forEach((r) => (r.read_at = null)), run: () => markTicketReadAction("SLOT-102") },
  {
    name: "GET /api/ticket-status?ticket=SLOT-102 (the answer is the state of the own run)",
    prep: (w) => w.fake.tables.ticket_runs.forEach((r) => (r.attempts = r.user_id === w.A.user ? 5 : 2)),
    // the fingerprint of the own run carries the own attempt counter (5 for A, 2 for B, set in prep); the layout of the string is not asserted
    run: async (_db, _u, w, side) => {
      const body = (await (await GET(new Request("http://localhost/api/ticket-status?ticket=SLOT-102"))).json()) as { waiting: boolean; fingerprint: string }
      const own = w.fake.tables.ticket_runs.find((r) => r.id === (side === "b" ? w.B : w.A).tr[1])
      return { waiting: body.waiting, ownAttempts: body.fingerprint.split("|").includes(String(own?.attempts)) }
    },
    scalar: { a: { waiting: true, ownAttempts: true }, b: { waiting: true, ownAttempts: true } },
  },
  { name: "markStandupReadAction", writes: "standups", run: () => markStandupReadAction() },
  { name: "startNextSprintAction (no input: only the user of the session)", rpc: "start_next_sprint", world: { a: "finished", b: "finished" }, run: async () => (await startNextSprintAction().catch((e: unknown) => String(e))), scalar: { a: "Error: redirect:/app", b: "Error: redirect:/app" } },
]

describe("entries with an id from the browser", () => {
  beforeEach(() => {
    ai.calls.length = 0
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  it.each(ACTION_CASES.map((c) => [c.name, c] as const))("%s: only own rows, nothing of the other user", async (_name, c) => {
    expect(await violations(c, "b", false)).toEqual([])
    expect(await violations(c, "a", false)).toEqual([])
  })

  it.each(ACTION_CASES.filter((c) => c.noCanary === undefined).map((c) => [c.name, c] as const))("%s: CANARY - with the user filters off the assertions fail", async (_name, c) => {
    expect((await violations(c, "b", true)).filter((v) => !v.startsWith("positive control") && !v.startsWith("threw:")).length).toBeGreaterThan(0)
  })

  it("a hostile message to Kai: no AI call, nothing written anywhere, rows of A deep-equal", async () => {
    const w = buildWorld()
    env.admin = w.fake
    env.sessionUser = w.B.user
    const before = w.fake.snapshot()
    expect(await sendKaiMessageAction(w.A.tr[1], "AttackQuestion")).toEqual({ status: "refused" })
    expect(ai.calls).toHaveLength(0)
    expect(w.fake.snapshot()).toEqual(before)
  })

  it("a hostile note id: the answer is the same ok as for a missing note, and the note of A stays", async () => {
    const w = buildWorld()
    env.admin = w.fake
    env.sessionUser = w.B.user
    const before = w.rowsOf("a")
    expect(await deleteMemoryNoteAction(w.A.notes.live[0])).toEqual({ ok: true })
    expect(await deleteMemoryNoteAction("22222222-2222-4222-8222-222222222222")).toEqual({ ok: true })
    expect(w.rowsOf("a")).toEqual(before)
  })

  it("S6: the message of B reaches the model with nothing of A (history, memory, criteria, ticket)", async () => {
    const w = buildWorld()
    env.admin = w.fake
    env.sessionUser = w.B.user
    const out = await sendKaiMessageAction(w.B.tr[1], "BravoOwnQuestion")
    expect(out.status).toBe("ok")
    expect(ai.calls).toHaveLength(1)
    const sent = JSON.stringify(ai.calls[0])
    for (const m of w.markersOf("a")) expect(sent).not.toContain(m)
    // the positive control: the model does get B's history and B's memory
    expect(sent).toContain("BravoQuestion0")
    expect(sent).toContain("BravoNote0")
    // and the pair is saved under B, against B's ticket run
    const saved = w.fake.tables.chat_messages.filter((m) => String(m.content).includes("BravoOwnQuestion") || m.content === "Kai says hello")
    expect(saved).toHaveLength(2)
    for (const m of saved) expect([m.user_id, m.ticket_run_id]).toEqual([w.B.user, w.B.tr[1]])
  })
})

describe("GET /api/ticket-status", () => {
  const ask = async (w: World, user: string | null, code: string | null): Promise<{ status: number; body: unknown }> => {
    env.admin = w.fake
    env.sessionUser = user
    const res = await GET(new Request(`http://localhost/api/ticket-status${code === null ? "" : `?ticket=${code}`}`))
    return { status: res.status, body: await res.json() }
  }

  it("answers B from B's ticket run: the same answer as in a world where A does not exist", async () => {
    const withA = buildWorld()
    const withoutA = buildWorld({ a: "none" })
    for (const code of ["SLOT-101", "SLOT-102", "SLOT-103"]) {
      const full = await ask(withA, withA.B.user, code)
      const alone = await ask(withoutA, withoutA.B.user, code)
      expect(full).toEqual(alone)
      expect(full.status).toBe(200)
      for (const m of withA.markersOf("a")) expect(JSON.stringify(full.body)).not.toContain(m)
    }
  })

  it("every row the endpoint reads belongs to the user; the answer for A shows A's own state (positive control)", async () => {
    const w = buildWorld()
    w.fake.clearJournal()
    await ask(w, w.B.user, "SLOT-102")
    for (const e of w.fake.journal) for (const row of e.matched) expect(e.table === "users" ? row.id : (row.user_id ?? w.B.user)).toBe(w.B.user)
    // B's ticket run SLOT-102 has a PR and a red report; make A's different and see that A gets its own
    const mine = w.fake.tables.ticket_runs.find((r) => r.id === w.A.tr[1])
    if (mine) mine.attempts = 5
    const asA = await ask(w, w.A.user, "SLOT-102")
    const asB = await ask(w, w.B.user, "SLOT-102")
    expect(JSON.stringify(asA.body)).not.toEqual(JSON.stringify(asB.body))
  })

  it("an unknown code, a malformed code, no session and a user without a run are refused, never answered from somebody else's run", async () => {
    const w = buildWorld({ b: "none" })
    expect((await ask(w, w.B.user, "SLOT-102")).status).toBe(404)
    expect((await ask(w, w.A.user, "SLOT-999")).status).toBe(404)
    expect((await ask(w, w.A.user, "slot-102")).status).toBe(400)
    expect((await ask(w, w.A.user, null)).status).toBe(400)
    expect((await ask(w, null, "SLOT-102")).status).toBe(401)
  })
})
