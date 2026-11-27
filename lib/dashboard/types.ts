// Domain types of the dashboard screens that are not backed by real data yet (standup, memory, Ana's review).
export type PersonaKey = "ana" | "kai" | "noor"

export type RubricKey = "edgeCases" | "structure" | "readability" | "robustness" | "fitsCodebase"
export type RubricLevel = "good" | "improve" | "attention"
/** Ana's analysis of one review as the screen shows it (from `reviews.rubric_scores`, checked: lib/reviews/screen.ts). */
export type ReviewDetail = {
  summary: string
  remarks: ReadonlyArray<{ rubric: RubricKey; text: string }>
  rubrics: ReadonlyArray<{ key: RubricKey; level: RubricLevel; comment: string }>
}

export type StandupLine = { persona: PersonaKey; text: string }
export type StandupView = { id: string; day: number; sprint: number; date: string; lines: ReadonlyArray<StandupLine> }

export type NoteKind = "strength" | "work-on"
export type MemoryNote = { id: string; persona: PersonaKey; kind: NoteKind; text: string; /** Code of the source ticket; null when the ticket run is gone. */ ticket: string | null; date: string }

export type RetroView = {
  sprint: number
  name: string
  /** `sprint_runs.completed_at` (ISO). */
  date: string
  days: number
  tiles: { closed: number; tries: number; questions: number }
  timeline: ReadonlyArray<{ day: number; ticket: string; tries: number }>
}
