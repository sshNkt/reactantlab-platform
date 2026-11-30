import { describe, expect, it } from "vitest"
import { applyFromRetro, retroSourceText, withFromRetro } from "@/lib/standup/from-retro"
import { ensureWorkOnNext } from "@/lib/retro/work-on-next"
import { splitStandups } from "@/lib/standup/view"
import { TOPIC, type DesiredNote } from "@/lib/memory/types"
import type { StandupRow } from "@/lib/standup/store"
import { memoryWorld } from "./stubs/memory-world"

const row = (code: string, sprint: number, day: number, at: string): StandupRow => ({
  id: `s-${code}`, ticketRunId: `r-${code}`, ticketCode: code, day, sprint, createdAt: at, readAt: null,
  lines: [
    { persona: "ana", text: "Yesterday you merged SLOT-103. Today: SLOT-201." },
    { persona: "kai", text: "Start with the sign-in test." },
    { persona: "noor", text: "Clients want to see their bookings." },
  ],
})
const ROWS = [row("SLOT-103", 1, 3, "2027-01-14T09:00:00Z"), row("SLOT-201", 2, 1, "2027-01-15T09:00:00Z"), row("SLOT-202", 2, 2, "2027-01-16T09:00:00Z")]
const edge: DesiredNote = { persona: "ana", topic: TOPIC.rubric("edge_cases"), kind: "work_on", note: "Check edge cases: empty and boundary inputs slip through", source: "review:x", ticketRunId: null }

async function afterRetro() {
  const w = memoryWorld()
  await w.store.upsert({ userId: "u1", sprintRunId: "sr-1", note: edge })
  await ensureWorkOnNext(w.store, { userId: "u1", sprintRunId: "sr-1", sprintPosition: 1 })
  return w
}
const source = async (w: Awaited<ReturnType<typeof afterRetro>>) => retroSourceText(await w.store.listAll("u1"))

describe("From the retro in the standup of Sprint 2 · Day 1", () => {
  it("restores the source text (not 'Next sprint — ...') with a lowercase first letter", async () => {
    expect(await source(await afterRetro())).toBe("check edge cases: empty and boundary inputs slip through")
  })
  it("adds the sentence to Ana's line of Sprint 2 · Day 1 only, at the end", async () => {
    const out = applyFromRetro(ROWS, await source(await afterRetro()))
    const ana = (code: string) => out.find((r) => r.ticketCode === code)!.lines.find((l) => l.persona === "ana")!.text
    expect(ana("SLOT-201")).toBe("Yesterday you merged SLOT-103. Today: SLOT-201. From the retro — check edge cases: empty and boundary inputs slip through.")
    expect(ana("SLOT-202")).toBe("Yesterday you merged SLOT-103. Today: SLOT-201.")
    expect(ana("SLOT-103")).toBe("Yesterday you merged SLOT-103. Today: SLOT-201.")
  })
  it("leaves Kai, Noor and the stored snapshot untouched", async () => {
    const out = applyFromRetro(ROWS, "x")
    const day1 = out.find((r) => r.ticketCode === "SLOT-201")!
    expect(day1.lines.filter((l) => l.persona !== "ana")).toEqual(ROWS[1].lines.filter((l) => l.persona !== "ana"))
    expect(ROWS[1].lines[0].text).toBe("Yesterday you merged SLOT-103. Today: SLOT-201.")
  })
  it("the addendum is on the screen model (today)", async () => {
    const { today } = splitStandups(applyFromRetro(ROWS, "x"), "SLOT-201")
    expect(today?.lines[0].text).toContain("From the retro — x.")
  })
  it("a deleted note: the addendum disappears from the screen", async () => {
    const w = await afterRetro()
    expect(splitStandups(applyFromRetro(ROWS, await source(w)), "SLOT-201").today?.lines[0].text).toContain("From the retro")
    w.remove("u1", w.active("u1", "noor")[0].id)
    expect(await source(w)).toBeNull()
    const after = splitStandups(applyFromRetro(ROWS, await source(w)), "SLOT-201")
    expect(after.today?.lines[0].text).toBe("Yesterday you merged SLOT-103. Today: SLOT-201.")
    expect(JSON.stringify(after)).not.toContain("From the retro")
  })
  it("no note at all: no addendum", async () => {
    const w = memoryWorld()
    expect(applyFromRetro(ROWS, retroSourceText(await w.store.listAll("u1")))).toEqual(ROWS)
  })
  it("ignores a note with a foreign source or without the prefix", () => {
    const base = { id: "m", persona: "noor" as const, topic: TOPIC.workOnNext, kind: "work_on" as const, ticketRunId: null, ticketCode: null, updatedAt: "2027-01-14T10:00:00Z", deletedAt: null }
    expect(retroSourceText([{ ...base, note: "Next sprint — x", source: "chat:1" }])).toBeNull()
    expect(retroSourceText([{ ...base, note: "something else", source: "retro:1" }])).toBeNull()
    expect(retroSourceText([{ ...base, note: "Next sprint — x", source: "retro:1" }])).toBe("x")
  })
  it("withFromRetro ends the line with a full stop", () => {
    expect(withFromRetro("Hello. ", "a b")).toBe("Hello. From the retro — a b.")
  })
})
