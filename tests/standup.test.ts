import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ensureStandups, type PendingStandup, type StandupWriter } from "@/lib/standup/ensure"
import { fillPlaceholders, linesFromSkeleton, parseLines } from "@/lib/standup/lines"
import { markStandupsRead, type StandupRow } from "@/lib/standup/store"
import { hasUnreadStandup, splitStandups } from "@/lib/standup/view"
import { feedEvent } from "@/lib/dashboard/feed"
import { pickNextStep } from "@/lib/dashboard/next-step"
import type { StandupLine } from "@/lib/dashboard/types"
import type { NewActivity } from "@/lib/tickets/types"

const SKELETON = { ana: "Hi {name}. Today it's {ticket}. Spec: /api/{id}.", kai: "Start from the hours.", noor: "Clients call the salon." }

function memoryWriter(pending: PendingStandup[]) {
  const rows = new Map<string, StandupLine[]>()
  const activity: NewActivity[] = []
  const writer: StandupWriter = {
    async listPending() {
      // Pending: no standup row, or a row whose feed line is missing.
      return pending
        .filter((p) => !rows.has(p.ticketRunId) || !activity.some((a) => a.dedupe_key === `standup_posted:${p.ticketRunId}`))
        .map((p) => ({ ...p, hasStandup: rows.has(p.ticketRunId) }))
    },
    async insert(row) {
      if (rows.has(row.ticketRunId)) return false
      rows.set(row.ticketRunId, row.lines)
      return true
    },
    async addActivity(a) {
      if (activity.some((x) => x.user_id === a.user_id && x.dedupe_key === a.dedupe_key)) return false
      activity.push(a)
      return true
    },
  }
  return { writer, rows, activity }
}

const pending = (over: Partial<PendingStandup> = {}): PendingStandup => ({
  ticketRunId: "tr1", userId: "u1", sprintRunId: "sr1", code: "SLOT-102", skeleton: SKELETON, login: "octo", hasStandup: false, ...over,
})

describe("standup lines", () => {
  it("substitutes {name} and {ticket} and nothing else", () => {
    expect(fillPlaceholders("{name} / {ticket} / {id} / {name}", { name: "octo", ticket: "SLOT-1" })).toBe("octo / SLOT-1 / {id} / octo")
    const lines = linesFromSkeleton(SKELETON, { name: "octo", ticket: "SLOT-102" })
    expect(lines.map((l) => l.persona)).toEqual(["ana", "kai", "noor"])
    expect(lines[0].text).toBe("Hi octo. Today it's SLOT-102. Spec: /api/{id}.")
  })
  it("keeps texts without placeholders as they are and skips missing or empty replies", () => {
    expect(linesFromSkeleton({ kai: "Plain.", noor: "  ", ana: 5 }, { name: "o", ticket: "T" })).toEqual([{ persona: "kai", text: "Plain." }])
    expect(linesFromSkeleton({}, { name: "o", ticket: "T" })).toEqual([])
    expect(linesFromSkeleton(null, { name: "o", ticket: "T" })).toEqual([])
  })
  it("reads stored lines and drops malformed ones", () => {
    expect(parseLines([{ persona: "ana", text: "x" }, { persona: "bob", text: "y" }, "z", { persona: "kai" }])).toEqual([{ persona: "ana", text: "x" }])
    expect(parseLines("nope")).toEqual([])
  })
})

describe("ensureStandups", () => {
  it("writes the snapshot once and the feed line once, however often it is called", async () => {
    const w = memoryWriter([pending()])
    expect(await ensureStandups(w.writer, "sr1")).toBe(1)
    expect(await ensureStandups(w.writer, "sr1")).toBe(0)
    expect(w.rows.get("tr1")?.[0].text).toContain("octo")
    expect(w.activity).toHaveLength(1)
    expect(w.activity[0]).toMatchObject({ kind: "standup_posted", dedupe_key: "standup_posted:tr1", params: { ticketCode: "SLOT-102" } })
  })
  it("when another call won the insert, adds no standup and still keeps the feed line single", async () => {
    const w = memoryWriter([pending()])
    w.rows.set("tr1", [])
    const racing: StandupWriter = { ...w.writer, listPending: async () => [pending()] }
    expect(await ensureStandups(racing, "sr1")).toBe(0)
    expect(await ensureStandups(racing, "sr1")).toBe(0)
    expect(w.activity).toHaveLength(1)
  })
  it("repairs a feed line that was lost (the standup exists, the line write failed once)", async () => {
    const w = memoryWriter([pending()])
    const realAdd = w.writer.addActivity
    let failOnce = true
    w.writer.addActivity = async (a) => {
      if (failOnce) {
        failOnce = false
        throw new Error("db blip")
      }
      return realAdd(a)
    }
    await expect(ensureStandups(w.writer, "sr1")).rejects.toThrow()
    expect(w.rows.has("tr1")).toBe(true)
    expect(w.activity).toHaveLength(0)
    expect(await ensureStandups(w.writer, "sr1")).toBe(0)
    expect(w.activity).toHaveLength(1)
    expect(w.rows.size).toBe(1)
    await ensureStandups(w.writer, "sr1")
    expect(w.activity).toHaveLength(1)
  })
  it("creates the fallback standup for a ticket that opened earlier, and skips a ticket without replies", async () => {
    const w = memoryWriter([pending(), pending({ ticketRunId: "tr2", code: "SLOT-103", skeleton: {} })])
    expect(await ensureStandups(w.writer, "sr1")).toBe(1)
    expect([...w.rows.keys()]).toEqual(["tr1"])
  })
})

const row = (over: Partial<StandupRow> = {}): StandupRow => ({
  id: "s1", ticketRunId: "tr1", ticketCode: "SLOT-102", day: 2, sprint: 1, createdAt: "2027-01-12T10:00:00Z", readAt: null, lines: [{ persona: "ana", text: "x" }], ...over,
})

describe("screen data and Home", () => {
  it("today is the standup of the current ticket, earlier ones follow newest first", () => {
    const rows = [row({ id: "a", ticketCode: "SLOT-101", createdAt: "2027-01-11T10:00:00Z", day: 1 }), row({ id: "b" }), row({ id: "c", ticketCode: "SLOT-100", createdAt: "2027-01-10T10:00:00Z" })]
    const s = splitStandups(rows, "SLOT-102")
    expect(s.today).toMatchObject({ id: "b", day: 2, sprint: 1 })
    expect(s.earlier.map((e) => e.id)).toEqual(["a", "c"])
    expect(splitStandups([], "SLOT-102")).toEqual({ today: null, earlier: [] })
  })
  it("is unread only for the current ticket's standup without read_at", () => {
    expect(hasUnreadStandup([row()], "SLOT-102")).toBe(true)
    expect(hasUnreadStandup([row({ readAt: "2027-01-12T11:00:00Z" })], "SLOT-102")).toBe(false)
    expect(hasUnreadStandup([row({ ticketCode: "SLOT-101" })], "SLOT-102")).toBe(false)
    expect(hasUnreadStandup([row()], null)).toBe(false)
  })
  const progress = (over: object) => ({ sprintPosition: 1, sprintDone: false, ticket: { code: "SLOT-102", tests: null, passed: 0, total: 0, ...over } })
  it("next step 5: unread standup and no test results yet", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: progress({ standupUnread: true }) })).toEqual({ key: "standup" })
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: progress({ standupUnread: false }) })).toEqual({ key: "open-ticket", code: "SLOT-102" })
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: progress({ standupUnread: true, tests: "failed", passed: 1, total: 3 }) })).toMatchObject({ key: "see-results" })
  })
  it("the feed says Ana posted today's standup and links to the Standup screen", () => {
    const e = feedEvent({ id: "1", kind: "standup_posted", params: { ticketCode: "SLOT-102" }, url: null, created_at: "2027-01-12T10:00:00Z" })
    expect(e).toMatchObject({ text: "Ana posted today's standup", href: "/app/standup" })
  })
})

/** The rows of `standups` as a chainable fake of `update().eq().is().select()`: the condition is applied like the database would. */
function fakeDb(rows: { user_id: string; read_at: string | null }[]) {
  const where: { user?: string; unread?: boolean } = {}
  let patch: { read_at: string } | null = null
  const chain = {
    update(p: { read_at: string }) {
      patch = p
      return chain
    },
    eq(_c: string, v: string) {
      where.user = v
      return chain
    },
    is() {
      where.unread = true
      return chain
    },
    async select() {
      const hit = rows.filter((r) => r.user_id === where.user && (!where.unread || r.read_at === null))
      for (const r of hit) r.read_at = patch!.read_at
      return { data: hit.map((_, i) => ({ id: String(i) })), error: null }
    },
  }
  return { from: () => chain } as unknown as Parameters<typeof markStandupsRead>[2]
}

describe("markStandupsRead", () => {
  it("sets read_at once: a repeat changes nothing and keeps the first time", async () => {
    const rows = [{ user_id: "u1", read_at: null as string | null }, { user_id: "u2", read_at: null as string | null }]
    const db = fakeDb(rows)
    expect(await markStandupsRead("u1", new Date("2027-01-12T10:00:00Z"), db)).toBe(true)
    expect(await markStandupsRead("u1", new Date("2027-01-12T12:00:00Z"), db)).toBe(false)
    expect(rows[0].read_at).toBe("2027-01-12T10:00:00.000Z")
    expect(rows[1].read_at).toBeNull()
  })
})

describe("RL-10 migration", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261128120000_rl10_standups.sql"), "utf8")
  it("one standup per ticket run, read_at, dedupe key, grants for the server only", () => {
    expect(sql).toMatch(/standups_ticket_run_id_key unique \(ticket_run_id\)/)
    expect(sql).toMatch(/add column read_at timestamptz;/)
    expect(sql).toMatch(/unique \(ticket_run_id, dedupe_key\)/)
    expect(sql).toMatch(/grant select, insert, update on table public\.standups to service_role/)
    expect(sql).not.toMatch(/to (anon|authenticated)/)
    expect(sql).toContain("'standup_posted'")
  })
})
