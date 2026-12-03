import { beforeEach, describe, expect, it, vi } from "vitest"

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({
  tickets: [] as Row[],
  ticketRuns: [] as Row[],
  user: null as { id: string } | null,
  updates: 0,
}))

/** A tiny in-memory query builder: select / update with eq, is, neq filters, like the PostgREST calls of recordRead. */
function query(table: "tickets" | "ticket_runs") {
  const filters: Array<(r: Row) => boolean> = []
  let patch: Row | null = null
  const rows = () => (table === "tickets" ? db.tickets : db.ticketRuns).filter((r) => filters.every((f) => f(r)))
  const builder = {
    select: () => builder,
    update: (p: Row) => {
      patch = p
      return builder
    },
    eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), builder),
    is: (k: string, v: unknown) => (filters.push((r) => r[k] === v), builder),
    neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), builder),
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown) => {
      const hit = rows()
      if (patch) {
        db.updates += hit.length
        for (const r of hit) Object.assign(r, patch)
      }
      return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(resolve)
    },
  }
  return builder
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (t: "tickets" | "ticket_runs") => query(t) }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: db.user } }) }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { deletion_started_at: null }, error: null }) }) }) }) }) }))
// The other actions of the file pull in GitHub and project setup; they are not under test.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: vi.fn(), getOrg: vi.fn() }))
vi.mock("@/lib/projects/store", () => ({ createSupabaseStartStore: vi.fn() }))
vi.mock("@/lib/projects/start-project", () => ({ startProject: vi.fn() }))
vi.mock("@/lib/projects/resend-invite", () => ({ resendInvite: vi.fn() }))
vi.mock("@/lib/tickets/start", () => ({ ensureTicketRuns: vi.fn() }))
vi.mock("@/lib/tickets/supabase-store", () => ({ createSupabaseTicketStore: vi.fn() }))

import { markTicketReadAction } from "@/app/app/actions"
import { recordRead } from "@/lib/tickets/read"

const AT = new Date("2027-01-12T10:00:00Z")
beforeEach(() => {
  db.updates = 0
  db.user = { id: "u1" }
  db.tickets = [{ id: "t102", code: "SLOT-102" }, { id: "t103", code: "SLOT-103" }]
  db.ticketRuns = [
    { id: "r1", user_id: "u1", ticket_id: "t102", status: "in_progress", read_at: null },
    { id: "r2", user_id: "u1", ticket_id: "t103", status: "locked", read_at: null },
    { id: "r3", user_id: "u2", ticket_id: "t102", status: "open", read_at: null },
  ]
})
const readAt = (id: string) => db.ticketRuns.find((r) => r.id === id)?.read_at

describe("recordRead", () => {
  it("sets read_at for the user's own unlocked ticket", async () => {
    expect(await recordRead("u1", "SLOT-102", AT)).toBe(true)
    expect(readAt("r1")).toBe(AT.toISOString())
  })

  it("does not touch a row of another user", async () => {
    await recordRead("u1", "SLOT-102", AT)
    expect(readAt("r3")).toBeNull()
  })

  it("does not write for a locked ticket", async () => {
    expect(await recordRead("u1", "SLOT-103", AT)).toBe(false)
    expect(readAt("r2")).toBeNull()
  })

  it("writes once: a repeat keeps the first time", async () => {
    await recordRead("u1", "SLOT-102", AT)
    expect(await recordRead("u1", "SLOT-102", new Date("2027-01-13T00:00:00Z"))).toBe(false)
    expect(readAt("r1")).toBe(AT.toISOString())
  })

  it.each(["", "slot-102", "SLOT-102; drop", "SLOT-1".repeat(10), "../x"])("rejects the code %j before any query", async (code) => {
    expect(await recordRead("u1", code, AT)).toBe(false)
    expect(db.updates).toBe(0)
  })

  it("is false for an unknown ticket", async () => {
    expect(await recordRead("u1", "SLOT-999", AT)).toBe(false)
  })
})

describe("markTicketReadAction", () => {
  it("reads the user from the session, not from the input", async () => {
    await markTicketReadAction("SLOT-102")
    expect(readAt("r1")).not.toBeNull()
    expect(readAt("r3")).toBeNull()
  })

  it("ignores an invalid code", async () => {
    await markTicketReadAction("nope" as string)
    await markTicketReadAction(42 as unknown as string)
    expect(db.updates).toBe(0)
  })

  it("does nothing without a session", async () => {
    db.user = null
    await markTicketReadAction("SLOT-102")
    expect(db.updates).toBe(0)
  })

  it("does not throw when the database fails", async () => {
    db.tickets = null as never
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(markTicketReadAction("SLOT-102")).resolves.toBeUndefined()
    spy.mockRestore()
  })
})
