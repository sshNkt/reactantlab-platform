import { describe, expect, it } from "vitest"
import { ensureMemory, ensureMemorySafe, isUpToDate } from "@/lib/memory/ensure"
import { memoryBlock } from "@/lib/memory/prompt"
import { toMemoryNotes } from "@/lib/memory/view"
import { feedEvents, visibleActivity, type ActivityRow } from "@/lib/dashboard/feed"
import type { DesiredNote, MemoryHistory } from "@/lib/memory/types"
import { RUBRIC_KEYS } from "@/lib/reviews/rubrics"
import { memoryWorld } from "./stubs/memory-world"

// Fixture: made-up topics (more than the registry has) test the cap and eviction, so the topic is cast on purpose.
const note = (topic: string, over: Partial<DesiredNote> = {}): DesiredNote => ({ persona: "ana", topic: topic as DesiredNote["topic"], kind: "work_on", note: `note ${topic}`, source: `review:${topic}`, ticketRunId: null, ...over }) as DesiredNote
const SR = "sr1"

describe("at most 8 active notes per persona, eviction by updated_at", () => {
  it("evicts the least recently updated note on the 9th topic", async () => {
    const w = memoryWorld()
    for (let i = 0; i < 8; i++) await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note(`t${i}`) })
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("t0", { note: "refreshed" }) }) // t0 is the newest now
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("t8") })
    const topics = w.active("u1", "ana").map((n) => n.topic).sort()
    expect(topics).toHaveLength(8)
    expect(topics).not.toContain("t1")
    expect(topics).toContain("t0")
    expect(topics).toContain("t8")
  })
  it("the limit is per persona: other personas keep their notes", async () => {
    const w = memoryWorld()
    for (let i = 0; i < 9; i++) await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note(`t${i}`) })
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("a", { persona: "kai" }) })
    expect(w.active("u1", "ana")).toHaveLength(8)
    expect(w.active("u1", "kai")).toHaveLength(1)
  })
  it("an update does not evict anything", async () => {
    const w = memoryWorld()
    for (let i = 0; i < 8; i++) await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note(`t${i}`) })
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("t3", { note: "again" }) })
    expect(w.active("u1", "ana")).toHaveLength(8)
  })
  it("an evicted topic can come back, with a new feed event", async () => {
    const w = memoryWorld()
    for (let i = 0; i < 9; i++) await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note(`t${i}`) })
    expect(w.active("u1").some((n) => n.topic === "t0")).toBe(false)
    expect(w.events.some((e) => e.topic === "t0")).toBe(false) // its event went with it
    expect(await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("t0") })).toBe("inserted")
    expect(w.events.filter((e) => e.topic === "t0")).toHaveLength(1)
  })
})

describe("isolation by user", () => {
  it("notes, the limit and deletes of one user never touch another", async () => {
    const w = memoryWorld()
    for (let i = 0; i < 9; i++) await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note(`t${i}`) })
    await w.store.upsert({ userId: "u2", sprintRunId: SR, note: note("t0", { note: "theirs" }) })
    expect(w.active("u1")).toHaveLength(8)
    expect(w.active("u2")).toHaveLength(1)
    const mine = w.active("u1")[0]
    expect(w.remove("u2", mine.id)).toBe(false) // someone else's note: not deleted
    expect(w.active("u1")).toHaveLength(8)
    expect((await w.store.listAll("u2")).map((n) => n.note)).toEqual(["theirs"])
  })
})

describe("a deleted note never comes back", () => {
  it("not in the screen, the prompt or the feed, and not through a repeated event", async () => {
    const w = memoryWorld()
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("rubric:edge_cases", { note: "Check edge cases" }) })
    const stored = (await w.store.listAll("u1"))[0]
    expect(w.remove("u1", stored.id)).toBe(true)
    const all = await w.store.listAll("u1")
    expect(toMemoryNotes(all)).toEqual([])
    expect(memoryBlock(all, "ana")).toBe("")
    // the same topic written again: nothing changes, no second event
    expect(await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("rubric:edge_cases", { note: "new text" }) })).toBe("deleted")
    expect(w.active("u1")).toHaveLength(0)
    expect((await w.store.listAll("u1"))[0].note).toBe("Check edge cases")
    expect(w.events).toHaveLength(1)
  })
  it("a repeated delete or an unknown id changes nothing", async () => {
    const w = memoryWorld()
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("a") })
    const id = w.active("u1")[0].id
    expect(w.remove("u1", id)).toBe(true)
    expect(w.remove("u1", id)).toBe(false)
    expect(w.remove("u1", "nope")).toBe(false)
  })
  it("the recompute does not write a deleted topic again", async () => {
    const history: MemoryHistory = { tickets: [], blocks: [{ blockId: "bl1", reason: "tests_or_ci_modified", ticketRunId: null }] }
    const w = memoryWorld({ history: () => history })
    await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })
    w.remove("u1", w.active("u1")[0].id)
    w.store.upserts.length = 0
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })).toBe(0)
    expect(w.store.upserts).toHaveLength(0)
    expect(w.active("u1")).toHaveLength(0)
  })
})

describe("the feed event is written on insert only", () => {
  it("insert: one event; update and a kind switch: none; deleted: none", async () => {
    const w = memoryWorld()
    expect(await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("rubric:structure", { kind: "work_on" }) })).toBe("inserted")
    expect(w.events).toHaveLength(1)
    expect(w.events[0]).toMatchObject({ persona: "ana", topic: "rubric:structure", kind: "work_on", dedupeKey: `memory_noted:${w.active("u1")[0].id}` })
    expect(await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("rubric:structure", { note: "other text" }) })).toBe("updated")
    expect(await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("rubric:structure", { kind: "strength" }) })).toBe("updated")
    expect(w.active("u1")[0].kind).toBe("strength")
    expect(w.events).toHaveLength(1)
  })
  it("the event holds no note text", async () => {
    const w = memoryWorld()
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("t", { note: "SECRET TEXT" }) })
    expect(JSON.stringify(w.events)).not.toContain("SECRET")
  })
})

describe("ensureMemory", () => {
  const history: MemoryHistory = {
    tickets: ["SLOT-101", "SLOT-102", "SLOT-103"].map((code, i) => ({
      ticketRunId: `tr-${code}`,
      code,
      type: "feature",
      mergedAt: `2026-12-0${i + 1}T10:00:00Z`,
      mergedUnpassed: false,
      redRuns: 0,
      review: { id: `rv-${i}`, levels: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, "good"])) as never },
    })),
    blocks: [],
  }
  it("writes the notes once; a second call writes nothing", async () => {
    const w = memoryWorld({ history: () => history })
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })).toBe(6) // five rubrics + first try
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })).toBe(0)
    expect(w.events).toHaveLength(6)
  })
  it("a changed source updates the note without a new event", async () => {
    let h = history
    const w = memoryWorld({ history: () => h })
    await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })
    h = { ...history, tickets: [...history.tickets, { ...history.tickets[2], ticketRunId: "tr-4", code: "SLOT-104", mergedAt: "2026-12-04T10:00:00Z", review: { id: "rv-9", levels: history.tickets[2].review!.levels } }] }
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR })).toBe(6)
    expect(w.events).toHaveLength(6)
    expect(w.active("u1", "noor")[0].note).toBe("You shipped SLOT-104 on the first try")
  })
  it("ensureMemorySafe never throws (a failed history or write), and an absent store is fine", async () => {
    const bad = { ...memoryWorld().store, loadHistory: async () => Promise.reject(new Error("db")) }
    await expect(ensureMemorySafe(bad, { userId: "u", sprintRunId: SR })).resolves.toBeUndefined()
    await expect(ensureMemorySafe(undefined, { userId: "u", sprintRunId: SR })).resolves.toBeUndefined()
    const w = memoryWorld({ history: () => history })
    w.store.upsert = async () => Promise.reject(new Error("write"))
    await expect(ensureMemorySafe(w.store, { userId: "u", sprintRunId: SR })).resolves.toBeUndefined()
  })
  it("isUpToDate: deleted counts as done, a changed text does not", () => {
    const d = note("t")
    const stored = { id: "1", persona: "ana" as const, topic: "t", kind: "work_on" as const, note: d.note, source: d.source, ticketRunId: null, ticketCode: null, updatedAt: "", deletedAt: null }
    expect(isUpToDate(stored, d)).toBe(true)
    expect(isUpToDate({ ...stored, note: "old" }, d)).toBe(false)
    expect(isUpToDate({ ...stored, note: "old", deletedAt: "x" }, d)).toBe(true)
    expect(isUpToDate(undefined, d)).toBe(false)
  })
})

describe("screen and feed", () => {
  it("maps work_on to work-on and keeps a missing source ticket as null", async () => {
    const w = memoryWorld()
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("a", { kind: "work_on" }) })
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("b", { kind: "strength", persona: "kai" }) })
    const view = toMemoryNotes(await w.store.listAll("u1"))
    expect(view.map((n) => [n.persona, n.kind, n.ticket])).toEqual([["kai", "strength", null], ["ana", "work-on", null]])
  })
  const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({ id: "e1", kind: "memory_noted", params: { persona: "ana", topic: "t", kind: "work_on" }, url: null, created_at: "2026-12-01T10:00:00Z", memory: { note: "Check edge cases: empty and boundary inputs slip through", deleted_at: null }, ...over })
  it("prints '<Persona> noted: <note>' with a lower-case first letter and links to Team", () => {
    expect(feedEvents([row()])).toEqual([{ id: "e1", text: "Ana noted: check edge cases: empty and boundary inputs slip through", href: "/app/team", at: "2026-12-01T10:00:00Z" }])
    expect(feedEvents([row({ params: { persona: "kai" } })])[0].text.startsWith("Kai noted: ")).toBe(true)
    expect(feedEvents([row({ params: { persona: "noor" } })])[0].text.startsWith("Noor noted: ")).toBe(true)
  })
  it("the persona comes from the white list only", () => {
    expect(feedEvents([row({ params: { persona: "<b>Evil</b>" } })])).toEqual([])
    expect(feedEvents([row({ params: {} })])).toEqual([])
  })
  it("after the note is deleted (or gone) its row does not come back to the feed", () => {
    const deleted = row({ memory: { note: "x", deleted_at: "2026-12-02T00:00:00Z" } })
    expect(feedEvents([deleted])).toEqual([])
    expect(feedEvents([row({ memory: null })])).toEqual([])
    expect(visibleActivity([deleted, row({ id: "e2", memory: null }), row({ id: "e3" }), row({ id: "e4", kind: "merged", memory: null })]).map((r) => r.id)).toEqual(["e3", "e4"])
  })
})

describe("the cap of 8 topics per persona (no eviction loop)", () => {
  const ten = (): DesiredNote[] => Array.from({ length: 10 }, (_, i) => note(`topic${i}`))
  it("writes 8 topics, and a repeated recompute writes nothing and adds no feed event", async () => {
    const w = memoryWorld()
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR }, ten)).toBe(8)
    expect(w.events).toHaveLength(8)
    const ids = w.active("u1").map((n) => n.id).sort()
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: SR }, ten)).toBe(0)
    expect(w.events).toHaveLength(8)
    expect(w.active("u1").map((n) => n.id).sort()).toEqual(ids)
    expect(w.active("u1").map((n) => n.topic)).not.toContain("topic8")
  })
  it("other active notes of the persona (e.g. chat_red) take their places first; deleted topics take none", async () => {
    const w = memoryWorld()
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: note("chat_red", { persona: "ana" }) })
    await ensureMemory(w.store, { userId: "u1", sprintRunId: SR }, ten)
    expect(w.active("u1", "ana")).toHaveLength(8)
    expect(w.active("u1", "ana").map((n) => n.topic)).toContain("chat_red")
    const before = w.events.length
    await ensureMemory(w.store, { userId: "u1", sprintRunId: SR }, ten)
    expect(w.events).toHaveLength(before)
  })
})
