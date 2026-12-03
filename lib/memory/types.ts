import { RUBRIC_KEYS, type Level, type RubricKey } from "@/lib/reviews/rubrics"
import type { GradeBlockReason } from "@/lib/tickets/types"

export type MemoryPersona = "ana" | "kai" | "noor"
export type MemoryKind = "strength" | "work_on"

export const PERSONA_NAMES: Record<MemoryPersona, string> = { ana: "Ana", kai: "Kai", noor: "Noor" }
export const isMemoryPersona = (v: unknown): v is MemoryPersona => v === "ana" || v === "kai" || v === "noor"
export const isMemoryKind = (v: unknown): v is MemoryKind => v === "strength" || v === "work_on"

type RubricTopic = `rubric:${RubricKey}`

/** Topic keys. One note per (user, persona, topic). */
export const TOPIC = {
  rubric: (key: RubricKey): RubricTopic => `rubric:${key}`,
  blockTestsOrCi: "block:tests_or_ci_modified",
  blockSecretInCode: "block:secret_in_code",
  blockDiffOutsideTicket: "block:diff_outside_ticket",
  redRuns: "red_runs",
  chatRed: "chat_red",
  firstTry: "first_try",
  /** Written by the retro (lib/retro/work-on-next.ts); the prompts of Ana and Kai only read it. */
  workOnNext: "work_on_next",
} as const

/** The topic of the note of Ana for each reason of a block (RL-30). Ana has 5 rubrics + these 3 = 8 topics: all of MAX_ACTIVE_NOTES. */
export const BLOCK_TOPIC = {
  tests_or_ci_modified: TOPIC.blockTestsOrCi,
  secret_in_code: TOPIC.blockSecretInCode,
  diff_outside_ticket: TOPIC.blockDiffOutsideTicket,
} as const satisfies Record<GradeBlockReason, string>
export const BLOCK_TOPICS: readonly string[] = Object.values(BLOCK_TOPIC)

/**
 * The single source of memory topics: persona -> its topics (RL-43). Each persona may have at most MAX_ACTIVE_NOTES topics
 * (tests/memory-topics.test.ts); a topic written by code must be here under its persona (DesiredNote is typed by this registry).
 */
export const MEMORY_TOPICS = {
  ana: [...RUBRIC_KEYS.map((key) => TOPIC.rubric(key)), ...Object.values(BLOCK_TOPIC)],
  kai: [TOPIC.redRuns, TOPIC.chatRed],
  noor: [TOPIC.firstTry, TOPIC.workOnNext],
} as const satisfies Record<MemoryPersona, readonly string[]>

export type MemoryTopic<P extends MemoryPersona = MemoryPersona> = (typeof MEMORY_TOPICS)[P][number]

/** At most this many active notes per persona (the database evicts the least recently updated one beyond it). */
export const MAX_ACTIVE_NOTES = 8

/** A note to write: structural facts only, the text comes from `dashboardCopy.memory`. */
type DesiredNoteBody = {
  kind: MemoryKind
  note: string
  /** `review:<id>`, `block:<ticket_blocks id>`, `merge:<ticket run id>`, `chat:<message id>`. */
  source: string
  ticketRunId: string | null
}
/** A persona can only write its own topics (the union is discriminated by `persona`). */
export type DesiredNote = { [P in MemoryPersona]: { persona: P; topic: MemoryTopic<P> } & DesiredNoteBody }[MemoryPersona]

/** One closed ticket of the user, as the rules need it. */
export type TicketHistory = {
  ticketRunId: string
  code: string
  /** `tickets.type`. */
  type: string
  /** `ticket_runs.merged_at` (ISO). */
  mergedAt: string
  /** The ticket was merged without passing tests first (a `merged_unpassed` feed row exists). */
  mergedUnpassed: boolean
  /** Counted grade runs of the ticket with status failed (blocked, error and no_report runs are not counted). */
  redRuns: number
  /** The final review of Ana (see `finalLevels`), null when the ticket has none. */
  review: { id: string; levels: Record<RubricKey, Level> } | null
}

/** The latest fact of a block of one reason (`ticket_blocks`, RL-30). */
export type BlockHistory = { blockId: string; reason: GradeBlockReason; ticketRunId: string | null }

/** `blocks`: the latest block of each reason that happened (at most one per reason). */
export type MemoryHistory = { tickets: TicketHistory[]; blocks: BlockHistory[] }

/** A stored note as the screen, the prompts and the recompute read it. */
export type StoredNote = {
  id: string
  persona: MemoryPersona
  topic: string
  kind: MemoryKind
  note: string
  source: string
  ticketRunId: string | null
  ticketCode: string | null
  updatedAt: string
  deletedAt: string | null
}
