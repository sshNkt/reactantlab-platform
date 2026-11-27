import type { MemoryNote } from "@/lib/dashboard/types"
import type { StoredNote } from "./types"

/** Stored notes -> the Team screen (kind `work_on` is `work-on` there). Deleted notes never pass; newest first. */
export function toMemoryNotes(notes: ReadonlyArray<StoredNote>): MemoryNote[] {
  return notes
    .filter((n) => n.deletedAt === null)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map((n) => ({ id: n.id, persona: n.persona, kind: n.kind === "work_on" ? "work-on" : "strength", text: n.note, ticket: n.ticketCode, date: n.updatedAt }))
}
