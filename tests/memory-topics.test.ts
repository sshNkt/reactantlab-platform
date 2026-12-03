import { describe, expect, it } from "vitest"
import { chatRedNote, deriveNotes } from "@/lib/memory/rules"
import { MAX_ACTIVE_NOTES, MEMORY_TOPICS, PERSONA_NAMES, type MemoryHistory, type MemoryPersona, type StoredNote } from "@/lib/memory/types"
import { buildWorkOnNext } from "@/lib/retro/work-on-next"
import { RUBRIC_KEYS, type Level, type RubricKey } from "@/lib/reviews/rubrics"

const personas = Object.keys(MEMORY_TOPICS) as MemoryPersona[]
const topicsOf = (p: MemoryPersona): readonly string[] => MEMORY_TOPICS[p]

describe("memory topics registry (RL-43)", () => {
  it.each(personas)("%s has no more topics than MAX_ACTIVE_NOTES", (p) => {
    const count = topicsOf(p).length
    expect(
      count,
      `${PERSONA_NAMES[p]} has ${count} memory topics, more than MAX_ACTIVE_NOTES (${MAX_ACTIVE_NOTES}). upsert_memory would start evicting notes and capPerPersona would silently never write the extra topic. Decide the eviction rule with the owner (RL-43) before adding a topic.`,
    ).toBeLessThanOrEqual(MAX_ACTIVE_NOTES)
  })

  it("topics are unique within a persona and across personas", () => {
    for (const p of personas) expect(new Set(topicsOf(p)).size, `${PERSONA_NAMES[p]} has a duplicated topic`).toBe(topicsOf(p).length)
    const all = personas.flatMap(topicsOf)
    expect(new Set(all).size, "a topic is shared by two personas").toBe(all.length)
  })

  it("every topic the writers produce is registered under its persona", () => {
    const ticket = (n: number, redRuns: number): MemoryHistory["tickets"][number] => ({
      ticketRunId: `tr-${n}`, code: `SLOT-10${n}`, type: "feature", mergedAt: `2026-12-0${n}T10:00:00Z`, mergedUnpassed: false, redRuns,
      review: { id: `rv-${n}`, levels: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, "good"])) as Record<RubricKey, Level> },
    })
    const history: MemoryHistory = {
      tickets: [ticket(1, 3), ticket(2, 0), ticket(3, 0)],
      blocks: [
        { blockId: "b1", reason: "tests_or_ci_modified", ticketRunId: "tr-1" },
        { blockId: "b2", reason: "secret_in_code", ticketRunId: "tr-2" },
        { blockId: "b3", reason: "diff_outside_ticket", ticketRunId: "tr-3" },
      ],
    }
    const derived = deriveNotes(history)
    // Every rule fires on this history: 5 rubrics + 3 blocks (Ana), red_runs (Kai), first_try (Noor).
    expect(derived.map((n) => n.persona).sort()).toEqual([...Array(8).fill("ana"), "kai", "noor"])

    const chat = chatRedNote({ code: "SLOT-101", criteria: [{ text: "It works.", state: "failed" }], ticketRunId: "tr-1", messageId: "m1" })
    const source: StoredNote = {
      id: "n1", persona: "ana", topic: "rubric:edge_cases", kind: "work_on", note: "Check edge cases", source: "review:x",
      ticketRunId: null, ticketCode: null, updatedAt: "2026-12-01T10:00:00Z", deletedAt: null,
    }
    const retro = buildWorkOnNext({ sprintPosition: 1, sprintRunId: "sr1", source }).note
    expect(chat).not.toBeNull()
    expect(retro).not.toBeNull()

    for (const note of [...derived, chat, retro]) {
      if (!note) continue
      expect(topicsOf(note.persona), `topic ${note.topic} is not registered for ${PERSONA_NAMES[note.persona]}`).toContain(note.topic)
    }
    const written = new Set([...derived, chat, retro].flatMap((n) => (n ? [n.topic] : [])))
    for (const p of personas) for (const t of topicsOf(p)) expect(written, `topic ${t} is registered but no writer produces it`).toContain(t)
  })
})
