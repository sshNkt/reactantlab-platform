import { dashboardCopy } from "@/lib/copy"
import type { GradeBlockReason } from "@/lib/tickets/types"
import { RUBRIC_KEYS, isLevel, type Level, type RubricKey } from "@/lib/reviews/rubrics"
import { BLOCK_TOPIC, TOPIC, type DesiredNote, type MemoryHistory, type MemoryKind, type TicketHistory } from "./types"

const { memory } = dashboardCopy

/** Good on this many latest tickets with Ana's review in a row = a strength. */
export const GOOD_STREAK = 3
/** Needs attention on this many tickets in a row (Good resets, Could improve does not count) = to work on. */
export const ATTENTION_COUNT = 2
/** Red grade runs on one ticket before the merge that make a note of Kai. */
export const RED_RUNS_THRESHOLD = 3

/**
 * The final review of a ticket is its `reviews` row at the merged head with status done, ai_outcome ok or reused and rubric_scores.v = 1.
 * This takes the `rubric_scores` of such a row: the five levels, or null if the value is not a version 1 record with all five valid levels.
 */
export function finalLevels(rubricScores: unknown): Record<RubricKey, Level> | null {
  if (typeof rubricScores !== "object" || rubricScores === null) return null
  const { v, rubrics } = rubricScores as { v?: unknown; rubrics?: unknown }
  if (v !== 1 || typeof rubrics !== "object" || rubrics === null) return null
  const out: Partial<Record<RubricKey, Level>> = {}
  for (const key of RUBRIC_KEYS) {
    const level = (rubrics as Record<string, { level?: unknown } | null>)[key]?.level
    if (!isLevel(level)) return null
    out[key] = level
  }
  return out as Record<RubricKey, Level>
}

/**
 * The kind of the note of one rubric from the levels of the tickets with Ana's final review, oldest first (tickets without one are not in the list).
 * - Strength: Good on the last 3 of these tickets in a row (Could improve or Needs attention among them breaks the series).
 * - To work on: Needs attention on 2 tickets in a row. Good resets this series; Could improve (and a ticket without a review) neither breaks nor extends it.
 * Neither condition holds: the kind stays what it was (null = no note yet). A change of kind is an update of the same note.
 */
export function rubricKind(levels: ReadonlyArray<Level>): MemoryKind | null {
  let kind: MemoryKind | null = null
  let good = 0
  let attention = 0
  for (const level of levels) {
    good = level === "good" ? good + 1 : 0
    if (level === "good") attention = 0
    else if (level === "needs_attention") attention += 1
    if (good >= GOOD_STREAK) kind = "strength"
    else if (attention >= ATTENTION_COUNT) kind = "work_on"
  }
  return kind
}

const BLOCK_NOTE: Record<GradeBlockReason, string> = {
  tests_or_ci_modified: memory.blockTestsOrCiModified,
  secret_in_code: memory.blockSecretInCode,
  diff_outside_ticket: memory.blockDiffOutsideTicket,
}

const byMerge = (a: TicketHistory, b: TicketHistory): number => Date.parse(a.mergedAt) - Date.parse(b.mergedAt) || a.code.localeCompare(b.code)

/** A ticket that counts for Kai's red runs and Noor's first try: not a code review ticket (Kai's PR) and not merged without passing first. */
const countsForRuns = (t: TicketHistory): boolean => t.type !== "code_review" && !t.mergedUnpassed

/**
 * History -> notes (pure; the same history gives the same notes, so the recompute is idempotent). One note per topic; the source is the latest ticket:
 *  - Ana, one note per rubric (rubricKind), source = the final review of the latest ticket where the rubric has the level of the kind;
 *  - Ana, one note per reason of a block (tests or CI changed, a secret, files outside the ticket; RL-30), source = the latest block of the reason;
 *  - Kai, `red_runs`: the latest ticket with 3 or more red runs;
 *  - Noor, `first_try`: the latest ticket merged without a red run.
 * The text is only a template with a ticket code or a number: nothing that the student wrote.
 * `chat_red` (Kai) is written when the question is saved, not from here; `work_on_next` (Noor) is written by the retro (lib/retro/work-on-next.ts).
 */
export function deriveNotes(history: MemoryHistory): DesiredNote[] {
  const tickets = [...history.tickets].sort(byMerge)
  const notes: DesiredNote[] = []

  const reviewed = tickets.flatMap((t) => (t.review ? [{ ticket: t, review: t.review }] : []))
  for (const key of RUBRIC_KEYS) {
    const kind = rubricKind(reviewed.map((r) => r.review.levels[key]))
    if (kind === null) continue
    // The source is the latest ticket where the rubric has the level of the kind (Good for a strength, Needs attention for work on), i.e. where
    // the rule fired or was confirmed. A review with another level does not touch the note, so its ticket and date stay as they were.
    const level: Level = kind === "strength" ? "good" : "needs_attention"
    const source = [...reviewed].reverse().find((r) => r.review.levels[key] === level)
    if (!source) continue
    const text = memory.rubrics[key]
    notes.push({
      persona: "ana",
      topic: TOPIC.rubric(key),
      kind,
      note: kind === "strength" ? text.strength : text.workOn,
      source: `review:${source.review.id}`,
      ticketRunId: source.ticket.ticketRunId,
    })
  }

  for (const block of history.blocks) {
    notes.push({ persona: "ana", topic: BLOCK_TOPIC[block.reason], kind: "work_on", note: BLOCK_NOTE[block.reason], source: `block:${block.blockId}`, ticketRunId: block.ticketRunId })
  }

  const counted = tickets.filter(countsForRuns)
  const red = [...counted].reverse().find((t) => t.redRuns >= RED_RUNS_THRESHOLD)
  if (red) {
    notes.push({ persona: "kai", topic: TOPIC.redRuns, kind: "work_on", note: memory.redRuns(red.redRuns, red.code), source: `merge:${red.ticketRunId}`, ticketRunId: red.ticketRunId })
  }
  const clean = [...counted].reverse().find((t) => t.redRuns === 0)
  if (clean) {
    notes.push({ persona: "noor", topic: TOPIC.firstTry, kind: "strength", note: memory.firstTry(clean.code), source: `merge:${clean.ticketRunId}`, ticketRunId: clean.ticketRunId })
  }
  return notes
}

/**
 * Kai, a question in the chat: the first red criterion of the ticket's own set, by the order of the ticket. `rows` are the ticket's own
 * criteria with the state from the current report (regressions of other suites are not in it). Everything green or not run: null (no note).
 * The name is our own criterion text, not cut; only its trailing dots are dropped (the note puts it in quotes and ends the sentence itself).
 */
export function chatRedNote(input: { code: string; criteria: ReadonlyArray<{ text: string; state: string }>; ticketRunId: string; messageId: string }): DesiredNote | null {
  const red = input.criteria.find((c) => c.state === "failed")
  if (!red) return null
  return { persona: "kai", topic: TOPIC.chatRed, kind: "work_on", note: memory.chatRed(red.text.replace(/\.+$/, ""), input.code), source: `chat:${input.messageId}`, ticketRunId: input.ticketRunId }
}
