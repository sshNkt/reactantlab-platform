import { beforeEach, describe, expect, it, vi } from "vitest"
import { FakeSupabase, ownerOf, type Tables } from "./stubs/fake-supabase"
import { buildWorld, type Side, type World } from "./stubs/two-users-world"

const h = vi.hoisted(() => ({ session: null as unknown, admin: null as unknown, user: null as string | null }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user ? { id: h.user } : null } }) }, from: (t: string) => (h.session as FakeSupabase).client.from(t) }),
}))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => (h.admin as FakeSupabase).client }))
vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: () => Promise.reject(new Error("no GitHub")) }))
// the invite check talks to GitHub; here it only hands the stored status back
vi.mock("@/lib/projects/reconcile", () => ({ reconcileInvite: async (run: { invite_status: string }) => run.invite_status }))

import { getLiveSessionUserId } from "@/lib/account/gate"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadRun } from "@/lib/projects/load-run"

/**
 * RL-39 (B1): `loadRun`, the session and the gate read with the client of the SESSION (the browser's role):
 * their isolation is the row level security (loadRun also filters by user since RL-50: the two tests with a session client that lets every row through). The proof of the RLS is the SQL smoke test supabase/tests/rl39_isolation_smoke.sql (in CI,
 * job `migrations`, on a real database, including the exact query shape of `loadRun` in both orders of the runs). Here:
 *  - the read really goes through the session client, not the secret-key client (otherwise the RLS would not matter),
 *  - what the code does with the rows the policy lets through.
 * The session fake holds only the rows that the policies `<table>_select_own` let the user see: it MODELS the RLS and proves nothing about it.
 */
const policyView = (w: World, side: Side): Tables => {
  const owner = side === "a" ? w.A.user : w.B.user
  const out: Tables = {}
  for (const [name, rows] of Object.entries(w.fake.tables)) out[name] = structuredClone(rows.filter((r) => ["users", "sprint_runs", "ticket_runs"].includes(name) && ownerOf(name, r) === owner))
  return out
}

function setup(order: "a-older" | "b-older", side: Side = "b") {
  const w = buildWorld({ order })
  h.admin = w.fake
  h.session = new FakeSupabase(policyView(w, side))
  h.user = side === "a" ? w.A.user : w.B.user
  return w
}

describe("loadRun, the session and the gate read with the session client", () => {
  beforeEach(() => {
    h.user = null
  })

  it.each(["a-older", "b-older"] as const)("loadRun (%s): the run of the signed-in user, selected by the session client without a filter by user", async (order) => {
    const w = setup(order)
    const run = await loadRun(w.B.user, 1002, "bravologin")
    expect(run?.id).toBe(w.B.run)
    expect(JSON.stringify(run)).not.toContain("Alpha")
    const session = h.session as FakeSupabase
    const admin = h.admin as FakeSupabase
    expect(session.journal.filter((e) => e.table === "sprint_runs" && e.op === "select")).toHaveLength(1)
    // the admin client never reads the runs here (it only writes the invite status of the user's own run)
    expect(admin.journal.filter((e) => e.table === "sprint_runs" && e.op === "select")).toEqual([])
  })

  // RL-50: the filter by user in the query itself, a second guard next to the policy. The session fake here lets EVERY row through (as if the
  // RLS were off, or the entry point were handed to the secret-key client): without the filter the oldest run (A's) would come back for B.
  it.each(["a-older", "b-older"] as const)("loadRun (%s) with a session client that does not apply the RLS: still only the run of the user", async (order) => {
    const w = buildWorld({ order })
    h.admin = w.fake
    h.session = new FakeSupabase(structuredClone(w.fake.tables))
    h.user = w.B.user
    const run = await loadRun(w.B.user, 1002, "bravologin")
    expect(run?.id).toBe(w.B.run)
    for (const e of (h.session as FakeSupabase).journal) for (const row of e.matched) expect(ownerOf(e.table, row)).toBe(w.B.user)
  })

  it("loadRun CANARY: with the user filter switched off in the fake, the same call returns A's run (so the test above can fail)", async () => {
    const w = buildWorld({ order: "a-older" })
    h.admin = w.fake
    const session = new FakeSupabase(structuredClone(w.fake.tables))
    session.canary = true
    h.session = session
    h.user = w.B.user
    expect((await loadRun(w.B.user, 1002, "bravologin"))?.id).toBe(w.A.run)
  })

  it("loadRun as A returns A's run (positive control)", async () => {
    const w = setup("a-older", "a")
    expect((await loadRun(w.A.user, 1001, "alphalogin"))?.id).toBe(w.A.run)
  })

  it("loadRun for a user without a run is null, not the run of somebody else", async () => {
    const w = buildWorld({ b: "none" })
    h.admin = w.fake
    h.session = new FakeSupabase(policyView(w, "b"))
    h.user = w.B.user
    expect(await loadRun(w.B.user, 1002, "bravologin")).toBeNull()
  })

  it("getDashboardSession reads the profile of the session user with the session client", async () => {
    const w = setup("a-older")
    const session = await getDashboardSession()
    expect(session).toMatchObject({ userId: w.B.user, login: "bravologin" })
    expect((h.session as FakeSupabase).journal.some((e) => e.table === "users" && e.op === "select")).toBe(true)
    expect((h.admin as FakeSupabase).journal).toEqual([])
  })

  it("getLiveSessionUserId: the id of the session user; no session gives null; a user under deletion gives null", async () => {
    const w = setup("a-older")
    expect(await getLiveSessionUserId()).toBe(w.B.user)
    expect((h.admin as FakeSupabase).journal).toEqual([])
    h.user = null
    expect(await getLiveSessionUserId()).toBeNull()
    h.user = w.B.user
    ;(h.session as FakeSupabase).tables.users[0].deletion_started_at = "2027-01-13T00:00:00Z"
    expect(await getLiveSessionUserId()).toBeNull()
  })
})
