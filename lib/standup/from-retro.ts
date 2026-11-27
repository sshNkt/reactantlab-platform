import { dashboardCopy } from "@/lib/copy"
import { TOPIC, type StoredNote } from "@/lib/memory/types"
import { lowerFirst } from "@/lib/retro/work-on-next"
import type { StandupRow } from "./store"

/** The addendum goes to the standup of Sprint 2 · Day 1 only (the first ticket of the sprint after the retro of Sprint 1). */
export const FROM_RETRO_SPRINT = 2
export const FROM_RETRO_DAY = 1

/**
 * The source text of Work on next, restored from the active note of Noor (`work_on_next`, source `retro:<id>`): the note is
 * "Next sprint — {note}", so the prefix is cut off. No active note, a foreign source or a text without the prefix: null (no addendum).
 * The link to the note is the topic itself: there is one `work_on_next` per user, and it is the one the retro wrote; a deleted
 * note is not in `notes` (or has `deletedAt`), so the addendum disappears at the next display.
 */
export function retroSourceText(notes: ReadonlyArray<StoredNote>): string | null {
  const n = notes.find((x) => x.persona === "noor" && x.topic === TOPIC.workOnNext && x.deletedAt === null && x.source.startsWith("retro:"))
  const prefix = dashboardCopy.retro.nextSprintPrefix
  if (!n || !n.note.startsWith(prefix)) return null
  const text = n.note.slice(prefix.length).trim()
  return text === "" ? null : lowerFirst(text)
}

/** Ana's reply with "From the retro — {note}" as one more sentence at the end (a full stop closes it). */
export const withFromRetro = (anaText: string, source: string): string => `${anaText.trimEnd()} ${dashboardCopy.standup.fromRetro(source)}.`

/** Display-time substitution: the Ana line of the Sprint 2 · Day 1 standup gets the addendum; the stored snapshot is not changed. */
export function applyFromRetro(rows: ReadonlyArray<StandupRow>, source: string | null): StandupRow[] {
  if (source === null) return [...rows]
  return rows.map((r) =>
    r.sprint === FROM_RETRO_SPRINT && r.day === FROM_RETRO_DAY
      ? { ...r, lines: r.lines.map((l) => (l.persona === "ana" ? { ...l, text: withFromRetro(l.text, source) } : l)) }
      : r,
  )
}
