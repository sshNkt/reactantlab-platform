import type { Level, RubricKey } from "@/lib/reviews/rubrics"

export type MemoryPersona = "ana" | "kai" | "noor"
export type MemoryKind = "strength" | "work_on"

export const PERSONA_NAMES: Record<MemoryPersona, string> = { ana: "Ana", kai: "Kai", noor: "Noor" }
export const isMemoryPersona = (v: unknown): v is MemoryPersona => v === "ana" || v === "kai" || v === "noor"
export const isMemoryKind = (v: unknown): v is MemoryKind => v === "strength" || v === "work_on"

/** Topic keys. One note per (user, persona, topic). */
export const TOPIC = {
  rubric: (key: RubricKey) => `rubric:${key}`,
  blockTestsOrCi: "block:tests_or_ci_modified",
  redRuns: "red_runs",
  chatRed: "chat_red",
  firstTry: "first_try",
  /** Written by the retro (lib/retro/work-on-next.ts); the prompts of Ana and Kai only read it. */
  workOnNext: "work_on_next",
} as const

/** At most this many active notes per persona (the database evicts the least recently updated one beyond it). */
export const MAX_ACTIVE_NOTES = 8

/** A note to write: structural facts only, the text comes from `dashboardCopy.memory`. */
export type DesiredNote = {
  persona: MemoryPersona
  topic: string
  kind: MemoryKind
  note: string
  /** `review:<id>`, `block:<review id>`, `merge:<ticket run id>`, `chat:<message id>`. */
  source: string
  ticketRunId: string | null
}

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

export type BlockHistory = { reviewId: string; ticketRunId: string | null }

export type MemoryHistory = { tickets: TicketHistory[]; block: BlockHistory | null }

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
