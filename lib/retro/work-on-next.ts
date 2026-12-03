import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { dashboardCopy } from "@/lib/copy"
import { LAST_SPRINT_POSITION } from "@/lib/dashboard/next-step"
import { logError } from "@/lib/tickets/errors"
import type { MemoryStore } from "@/lib/memory/ensure"
import { isUpToDate } from "@/lib/memory/ensure"
import { BLOCK_TOPICS, TOPIC, type DesiredNote, type StoredNote } from "@/lib/memory/types"

const { retro } = dashboardCopy

/** First letter lowercase ("You handle..." -> "you handle..."); the rest is untouched. */
export const lowerFirst = (text: string): string => (text === "" ? text : text.charAt(0).toLowerCase() + text.slice(1))

const isActiveWorkOn = (n: StoredNote): boolean => n.deletedAt === null && n.kind === "work_on"
const newestFirst = (a: StoredNote, b: StoredNote): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)

/**
 * The source of "Work on next": an active To work on note by priority: block of Ana (any reason, RL-30; the newest by `updatedAt`), then a rubric of Ana (several: the newest by
 * `updatedAt`), then `red_runs` of Kai, then `chat_red` of Kai. None of them: null (the block is hidden, nothing is written).
 */
export function pickWorkOnNextSource(notes: ReadonlyArray<StoredNote>): StoredNote | null {
  const active = notes.filter(isActiveWorkOn)
  const block = active.filter((n) => n.persona === "ana" && BLOCK_TOPICS.includes(n.topic)).sort(newestFirst)[0]
  if (block) return block
  const rubric = active.filter((n) => n.persona === "ana" && n.topic.startsWith("rubric:")).sort(newestFirst)[0]
  if (rubric) return rubric
  return active.find((n) => n.persona === "kai" && n.topic === TOPIC.redRuns) ?? active.find((n) => n.persona === "kai" && n.topic === TOPIC.chatRed) ?? null
}

export type WorkOnNextOutput = {
  /** The text on the retro screen. After the last sprint: the text of the source as it is; otherwise "Next sprint — {note}". */
  screenText: string
  /** The note of Noor to write; null after the last sprint. */
  note: DesiredNote | null
}

/** Pure: the screen text and the note to write for a source. */
export function buildWorkOnNext(input: { sprintPosition: number; sprintRunId: string; source: StoredNote }): WorkOnNextOutput {
  if (input.sprintPosition >= LAST_SPRINT_POSITION) return { screenText: input.source.note, note: null }
  const text = retro.nextSprint(lowerFirst(input.source.note))
  return {
    screenText: text,
    note: { persona: "noor", topic: TOPIC.workOnNext, kind: "work_on", note: text, source: `retro:${input.sprintRunId}`, ticketRunId: null },
  }
}

/**
 * Work on next of a finished sprint. Reads the notes, picks the source, writes the note of Noor if a next sprint exists (idempotent: a note that
 * is up to date, or a topic the student deleted, is not written again), returns the screen text or null (no source: nothing to show or write).
 * A failed write is logged (database code only, no text) and does not hide the text; a failed read throws.
 * `upsert_memory` returning 'deleted' (the student deleted this topic) changes nothing on the screen.
 */
export async function ensureWorkOnNext(store: Pick<MemoryStore, "listAll" | "upsert">, input: { userId: string; sprintRunId: string; sprintPosition: number }): Promise<string | null> {
  const all = await store.listAll(input.userId)
  const source = pickWorkOnNextSource(all)
  if (!source) return null
  const out = buildWorkOnNext({ sprintPosition: input.sprintPosition, sprintRunId: input.sprintRunId, source })
  if (out.note) {
    const have = all.find((n) => n.persona === "noor" && n.topic === TOPIC.workOnNext)
    if (!isUpToDate(have, out.note)) {
      try {
        await store.upsert({ userId: input.userId, sprintRunId: input.sprintRunId, note: out.note })
      } catch (error) {
        if (await logUnlessUserGone(error, input.userId, "retro")) return null
        logError("work on next write failed", error, "retro")
      }
    }
  }
  return out.screenText
}
