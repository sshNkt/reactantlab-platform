import type { MemoryStore, UpsertOutcome } from "@/lib/memory/ensure"
import type { DesiredNote, MemoryHistory, MemoryPersona, StoredNote } from "@/lib/memory/types"

export type FeedEvent = { memoryId: string; userId: string; persona: MemoryPersona; topic: string; kind: string; dedupeKey: string }

/**
 * An in-memory model of `public.upsert_memory` (supabase/migrations/20261201120000_rl11_memories.sql), row by row as the SQL does it:
 * unique key (user, persona, topic) that also covers deleted rows; insert / update only while deleted_at is null; the event only on insert;
 * over 8 active notes the least recently updated others are removed for good; events of removed notes go along (on delete cascade).
 * The SQL itself is covered by the text checks in tests/rl11-memories-migration.test.ts.
 */
export function memoryWorld(opts: { history?: (userId: string) => MemoryHistory } = {}) {
  let clock = 0
  let seq = 0
  const notes: StoredNote[] = []
  const owners = new Map<string, string>()
  const events: FeedEvent[] = []
  const stamp = () => new Date(Date.UTC(2026, 11, 1, 0, 0, clock++)).toISOString()

  const store: MemoryStore & { upserts: DesiredNote[] } = {
    upserts: [],
    async loadHistory(userId) {
      return opts.history?.(userId) ?? { tickets: [], block: null }
    },
    async listAll(userId) {
      return notes.filter((n) => owners.get(n.id) === userId).map((n) => ({ ...n }))
    },
    async upsert({ userId, note }) {
      store.upserts.push(note)
      const existing = notes.find((n) => owners.get(n.id) === userId && n.persona === note.persona && n.topic === note.topic)
      if (existing) {
        if (existing.deletedAt !== null) return "deleted"
        Object.assign(existing, { kind: note.kind, note: note.note, source: note.source, ticketRunId: note.ticketRunId, updatedAt: stamp() })
        return "updated"
      }
      const id = `mem-${seq++}`
      owners.set(id, userId)
      const row: StoredNote = { id, persona: note.persona, topic: note.topic, kind: note.kind, note: note.note, source: note.source, ticketRunId: note.ticketRunId, ticketCode: null, updatedAt: stamp(), deletedAt: null }
      notes.push(row)
      const others = notes
        .filter((n) => owners.get(n.id) === userId && n.persona === note.persona && n.deletedAt === null && n.id !== id)
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      for (const old of others.slice(7)) {
        notes.splice(notes.indexOf(old), 1)
        for (let i = events.length - 1; i >= 0; i--) if (events[i].memoryId === old.id) events.splice(i, 1)
      }
      const key = `memory_noted:${id}`
      if (!events.some((e) => e.dedupeKey === key)) events.push({ memoryId: id, userId, persona: note.persona, topic: note.topic, kind: note.kind, dedupeKey: key })
      return "inserted" as UpsertOutcome
    },
  }
  /** What deleteNote does: soft delete of the user's own active note. */
  const remove = (userId: string, id: string): boolean => {
    const n = notes.find((x) => x.id === id && owners.get(x.id) === userId && x.deletedAt === null)
    if (!n) return false
    n.deletedAt = stamp()
    return true
  }
  const active = (userId: string, persona?: MemoryPersona) => notes.filter((n) => owners.get(n.id) === userId && n.deletedAt === null && (!persona || n.persona === persona))
  return { store, notes, events, remove, active }
}
