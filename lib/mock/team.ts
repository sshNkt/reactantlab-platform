import type { MockNote } from "./types"

/** Team memory. Noor has none on purpose: shows the empty state. */
export const mockNotes: ReadonlyArray<MockNote> = [
  { id: "n1", persona: "kai", kind: "work-on", text: "You skip edge cases with dates", ticket: "SLOT-101", date: "2027-01-11" },
  { id: "n2", persona: "ana", kind: "strength", text: "Writes clear PR descriptions", ticket: "SLOT-101", date: "2027-01-11" },
]
