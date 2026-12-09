import { describe, expect, it, vi } from "vitest"
import { buildWorkOnNext, ensureWorkOnNext, lowerFirst, pickWorkOnNextSource } from "@/lib/retro/work-on-next"
import { startNextSprint, type StartNextOutcome } from "@/lib/retro/start-sprint"
import { TOPIC, type DesiredNote, type MemoryPersona, type MemoryTopic, type StoredNote } from "@/lib/memory/types"
import { memoryWorld } from "./stubs/memory-world"

const SR = "sr-1"
// Fixture: the signature checks the persona/topic pair at the call site; the union is built with one cast inside.
type NoteOver = Partial<Pick<DesiredNote, "kind" | "note" | "source" | "ticketRunId">>
const n = <P extends MemoryPersona>(persona: P, topic: MemoryTopic<P>, note: string, over: NoteOver = {}): DesiredNote => ({ persona, topic, kind: "work_on", note, source: `review:${topic}`, ticketRunId: null, ...over }) as DesiredNote
const BLOCK = n("ana", TOPIC.blockTestsOrCi, "You changed test or CI files in a PR. Leave them as they are", { source: "block:b1" })
const EDGE = n("ana", TOPIC.rubric("edge_cases"), "Check edge cases: empty and boundary inputs slip through")
const NAMES = n("ana", TOPIC.rubric("readability"), "Use clearer names to make your code easier to follow")
const RED = n("kai", TOPIC.redRuns, "3 red runs on SLOT-102: run the tests locally before you push", { source: "merge:r2" })
const CHAT = n("kai", TOPIC.chatRed, 'You got stuck on "x" in SLOT-102: read the expected and got lines first', { source: "chat:m1" })

async function world(...notes: DesiredNote[]) {
  const w = memoryWorld()
  for (const note of notes) await w.store.upsert({ userId: "u1", sprintRunId: SR, note })
  return w
}
const pick = async (...notes: DesiredNote[]) => pickWorkOnNextSource(await (await world(...notes)).store.listAll("u1"))

describe("pickWorkOnNextSource: priority block -> Ana rubric -> Kai red runs -> Kai chat_red", () => {
  it("takes the block over everything", async () => {
    expect((await pick(CHAT, RED, EDGE, BLOCK))?.topic).toBe(TOPIC.blockTestsOrCi)
  })
  it("takes a rubric of Ana over Kai", async () => {
    expect((await pick(CHAT, RED, EDGE))?.topic).toBe("rubric:edge_cases")
  })
  it("of several rubrics takes the newest by updatedAt", async () => {
    expect((await pick(EDGE, NAMES))?.topic).toBe("rubric:readability")
    expect((await pick(NAMES, EDGE))?.topic).toBe("rubric:edge_cases")
  })
  it("takes red_runs over chat_red", async () => {
    expect((await pick(CHAT, RED))?.topic).toBe(TOPIC.redRuns)
  })
  it("takes chat_red when it is the only one", async () => {
    expect((await pick(CHAT))?.topic).toBe(TOPIC.chatRed)
  })
  it("none: null; strengths, Noor's notes and other personas' topics are not sources", async () => {
    expect(await pick()).toBeNull()
    expect(await pick(n("ana", TOPIC.rubric("structure"), "You structure code cleanly", { kind: "strength" }), n("noor", TOPIC.firstTry, "You shipped SLOT-101 on the first try", { kind: "strength" }), n("noor", TOPIC.workOnNext, "Next sprint — x"))).toBeNull()
  })
  it("a deleted note is skipped: the next one by priority is taken", async () => {
    const w = await world(BLOCK, EDGE)
    const block = (await w.store.listAll("u1")).find((x) => x.topic === TOPIC.blockTestsOrCi)!
    w.remove("u1", block.id)
    expect(pickWorkOnNextSource(await w.store.listAll("u1"))?.topic).toBe("rubric:edge_cases")
  })
})

describe("buildWorkOnNext", () => {
  const source = { note: "Check edge cases: empty and boundary inputs slip through" } as StoredNote
  it("with a next sprint: Next sprint — {note} with a lowercase first letter, and the note of Noor", () => {
    expect(buildWorkOnNext({ sprintPosition: 1, sprintRunId: SR, source })).toEqual({
      screenText: "Next sprint — check edge cases: empty and boundary inputs slip through",
      note: { persona: "noor", topic: "work_on_next", kind: "work_on", note: "Next sprint — check edge cases: empty and boundary inputs slip through", source: "retro:sr-1", ticketRunId: null },
    })
  })
  it("after the last sprint: the source text as it is, nothing to write", () => {
    expect(buildWorkOnNext({ sprintPosition: 2, sprintRunId: SR, source })).toEqual({ screenText: "Check edge cases: empty and boundary inputs slip through", note: null })
  })
  it("lowerFirst touches the first letter only", () => {
    expect(lowerFirst("You got stuck on \"X\"")).toBe("you got stuck on \"X\"")
    expect(lowerFirst("")).toBe("")
  })
})

describe("ensureWorkOnNext", () => {
  const input = { userId: "u1", sprintRunId: SR, sprintPosition: 1 }
  it("writes the note of Noor once and returns the screen text; a repeat writes nothing", async () => {
    const w = await world(EDGE)
    const before = w.store.upserts.length
    expect(await ensureWorkOnNext(w.store, input)).toBe("Next sprint — check edge cases: empty and boundary inputs slip through")
    expect(w.store.upserts.length).toBe(before + 1)
    expect(await ensureWorkOnNext(w.store, input)).toBe("Next sprint — check edge cases: empty and boundary inputs slip through")
    expect(w.store.upserts.length).toBe(before + 1)
    const noor = w.active("u1", "noor")
    expect(noor).toHaveLength(1)
    expect(noor[0]).toMatchObject({ topic: "work_on_next", kind: "work_on", source: "retro:sr-1", ticketRunId: null })
    expect(w.events.filter((e) => e.topic === "work_on_next")).toHaveLength(1)
  })
  it("a changed source updates the same note (one topic per user)", async () => {
    const w = await world(EDGE)
    await ensureWorkOnNext(w.store, input)
    await w.store.upsert({ userId: "u1", sprintRunId: SR, note: BLOCK })
    expect(await ensureWorkOnNext(w.store, { ...input, sprintRunId: "sr-1b" })).toBe("Next sprint — you changed test or CI files in a PR. Leave them as they are")
    expect(w.active("u1", "noor")).toHaveLength(1)
    expect(w.active("u1", "noor")[0].source).toBe("retro:sr-1b")
  })
  it("no source: null, nothing written", async () => {
    const w = await world()
    expect(await ensureWorkOnNext(w.store, input)).toBeNull()
    expect(w.store.upserts).toHaveLength(0)
  })
  it("last sprint: only the source text, nothing written", async () => {
    const w = await world(EDGE)
    const before = w.store.upserts.length
    expect(await ensureWorkOnNext(w.store, { ...input, sprintPosition: 2 })).toBe("Check edge cases: empty and boundary inputs slip through")
    expect(w.store.upserts.length).toBe(before)
    expect(w.active("u1", "noor")).toHaveLength(0)
  })
  it("a topic the student deleted is not written again, and the screen still shows the text", async () => {
    const w = await world(EDGE)
    await ensureWorkOnNext(w.store, input)
    w.remove("u1", w.active("u1", "noor")[0].id)
    const before = w.store.upserts.length
    expect(await ensureWorkOnNext(w.store, input)).toBe("Next sprint — check edge cases: empty and boundary inputs slip through")
    expect(w.store.upserts.length).toBe(before) // not even tried
    expect(w.active("u1", "noor")).toHaveLength(0)
  })
  it("'deleted' from the database does not change the text", async () => {
    const w = await world(EDGE)
    const store = { listAll: w.store.listAll, upsert: vi.fn(async () => "deleted" as const) }
    expect(await ensureWorkOnNext(store, input)).toContain("Next sprint — ")
  })
  it("a failed write is logged without its text, and does not hide the block", async () => {
    const w = await world(EDGE)
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const store = { listAll: w.store.listAll, upsert: vi.fn(async () => { throw new Error("secret-detail 42P01") }) }
    expect(await ensureWorkOnNext(store, input)).toContain("Next sprint — ")
    expect(spy).toHaveBeenCalled()
    expect(JSON.stringify(spy.mock.calls)).not.toContain("secret-detail")
    spy.mockRestore()
  })
  it("another user's notes are not read", async () => {
    const w = await world(EDGE)
    expect(await ensureWorkOnNext(w.store, { ...input, userId: "u2" })).toBeNull()
  })
})

describe("startNextSprint: Work on next is saved BEFORE the new sprint and its standups", () => {
  const ok = async (): Promise<StartNextOutcome> => ({ ok: true, created: true, sprintRunId: "run-2" })
  it("runs saveWorkOnNext, then startNext, then ensureTicketRuns", async () => {
    const order: string[] = []
    const deps = {
      hasRevokedAccess: async () => false,
      saveWorkOnNext: vi.fn(async () => void order.push("note")),
      startNext: vi.fn(async () => (order.push("rpc"), ok())),
      ensureTicketRuns: vi.fn(async () => void order.push("ensure")),
    }
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: true, sprintRunId: "run-2" })
    expect(order).toEqual(["note", "rpc", "ensure"])
    expect(deps.saveWorkOnNext).toHaveBeenCalledWith("u1")
  })
  it("a failed save is logged and the sprint still starts", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const deps = { hasRevokedAccess: async () => false, saveWorkOnNext: vi.fn(async () => { throw new Error("boom") }), startNext: vi.fn(ok), ensureTicketRuns: vi.fn(async () => undefined) }
    expect(await startNextSprint(deps, "u1")).toEqual({ ok: true, sprintRunId: "run-2" })
    expect(deps.ensureTicketRuns).toHaveBeenCalledWith("run-2")
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
  it("a repeat click repeats the idempotent save too", async () => {
    const w = await world(EDGE)
    const deps = {
      hasRevokedAccess: async () => false,
      saveWorkOnNext: async (id: string) => void (await ensureWorkOnNext(w.store, { userId: id, sprintRunId: SR, sprintPosition: 1 })),
      startNext: ok,
      ensureTicketRuns: async () => undefined,
    }
    await startNextSprint(deps, "u1")
    await startNextSprint(deps, "u1")
    expect(w.active("u1", "noor")).toHaveLength(1)
    expect(w.events.filter((e) => e.topic === "work_on_next")).toHaveLength(1)
  })
})
