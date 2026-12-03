import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { logError } from "@/lib/tickets/errors"
import { deriveNotes } from "./rules"
import { MAX_ACTIVE_NOTES, type DesiredNote, type MemoryHistory, type StoredNote } from "./types"

export type UpsertOutcome = "inserted" | "updated" | "deleted"

/** Persistence of the team memory. Implementation: ./store.ts (service role, server only). */
export interface MemoryStore {
  /** The closed tickets of the user with what the rules need (final review, red runs, exclusions) and the latest block of each reason (`ticket_blocks`). */
  loadHistory(userId: string): Promise<MemoryHistory>
  /** Every note of the user, deleted ones included (their keys are never written again). */
  listAll(userId: string): Promise<StoredNote[]>
  /** `upsert_memory`: one transaction, see the migration. */
  upsert(input: { userId: string; sprintRunId: string; note: DesiredNote }): Promise<UpsertOutcome>
}

/** The stored note already says what the rule says (or its topic was deleted by the user): nothing to write. */
export function isUpToDate(existing: StoredNote | undefined, note: DesiredNote): boolean {
  if (!existing) return false
  if (existing.deletedAt !== null) return true
  return existing.kind === note.kind && existing.note === note.note && existing.source === note.source && existing.ticketRunId === note.ticketRunId
}

/**
 * At most MAX_ACTIVE_NOTES topics per persona are written, so that the database never has to evict (an eviction followed by the next recompute
 * would write the evicted topic again, with a new feed event: a loop). Rule: notes of other topics that are active already (e.g. `chat_red`) take
 * their places first; the topics that are active already stay (stability); new topics fill what is left, in the order of the rules (the order of
 * `deriveNotes`). Topics the user deleted take no place: they are never written.
 */
export function capPerPersona(desired: ReadonlyArray<DesiredNote>, have: ReadonlyMap<string, StoredNote>): DesiredNote[] {
  const key = (n: { persona: string; topic: string }) => `${n.persona}:${n.topic}`
  const wanted = new Set(desired.map(key))
  const kept = new Set<string>()
  for (const persona of new Set(desired.map((d) => d.persona))) {
    const others = [...have.values()].filter((n) => n.persona === persona && n.deletedAt === null && !wanted.has(key(n))).length
    const candidates = desired.filter((d) => d.persona === persona && have.get(key(d))?.deletedAt == null)
    const ordered = [...candidates.filter((d) => have.has(key(d))), ...candidates.filter((d) => !have.has(key(d)))]
    for (const d of ordered.slice(0, Math.max(MAX_ACTIVE_NOTES - others, 0))) kept.add(key(d))
  }
  return desired.filter((d) => kept.has(key(d)))
}

/**
 * Recomputes the notes of the user from the history and writes what differs. Idempotent: a second call writes nothing; a note the user
 * deleted is never written again (also guarded by the unique key in the database); never more than 8 topics per persona (capPerPersona).
 * Returns the number of writes. `derive` is replaceable in tests.
 */
export async function ensureMemory(store: MemoryStore, input: { userId: string; sprintRunId: string }, derive: (history: MemoryHistory) => DesiredNote[] = deriveNotes): Promise<number> {
  const desired = derive(await store.loadHistory(input.userId))
  if (desired.length === 0) return 0
  const have = new Map((await store.listAll(input.userId)).map((n) => [`${n.persona}:${n.topic}`, n]))
  let written = 0
  for (const note of capPerPersona(desired, have)) {
    if (isUpToDate(have.get(`${note.persona}:${note.topic}`), note)) continue
    const outcome = await store.upsert({ userId: input.userId, sprintRunId: input.sprintRunId, note })
    if (outcome !== "deleted") written += 1
  }
  return written
}

/** `ensureMemory` that never throws: a missed write is repaired by the next call (merge, reconcile, cron). */
export async function ensureMemorySafe(store: MemoryStore | undefined, input: { userId: string; sprintRunId: string }): Promise<void> {
  if (!store) return
  try {
    await ensureMemory(store, input)
  } catch (error) {
    if (await logUnlessUserGone(error, input.userId, "memory")) return
    logError("ensure memory failed", error, "memory")
  }
}
