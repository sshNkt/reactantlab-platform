// Domain types of the dashboard screens that are not backed by real data yet (standup, retro, memory, Ana's review).
export type PersonaKey = "ana" | "kai" | "noor"

export type RubricKey = "edgeCases" | "structure" | "readability" | "robustness" | "fitsCodebase"
export type RubricLevel = "good" | "improve" | "attention"
export type ReviewView = {
  status: "approved" | "changes-requested"
  at: string
  summary: string
  rubrics: ReadonlyArray<{ key: RubricKey; level: RubricLevel; comment: string }>
  /** Hard block (changed tests or CI, secret in code, diff outside the ticket): red banner above the rubrics. */
  block?: { explanation: string }
}

export type StandupLine = { persona: PersonaKey; text: string }
export type StandupView = { day: number; sprint: number; date: string; lines: ReadonlyArray<StandupLine> }

export type NoteKind = "strength" | "work-on"
export type MemoryNote = { id: string; persona: PersonaKey; kind: NoteKind; text: string; ticket: string; date: string }

export type RetroView = {
  sprint: number
  name: string
  date: string
  days: number
  tiles: { closed: number; tries: number; questions: number }
  timeline: ReadonlyArray<{ day: number; ticket: string; tries: number }>
  remarks?: ReadonlyArray<StandupLine>
  workOnNext: string
}
