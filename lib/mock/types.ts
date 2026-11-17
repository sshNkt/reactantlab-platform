// Types of the dashboard test data. Real data replaces the mocks screen by screen.
export type PersonaKey = "ana" | "kai" | "noor"

export type RubricKey = "edgeCases" | "structure" | "readability" | "robustness" | "fitsCodebase"
export type RubricLevel = "good" | "improve" | "attention"
export type MockReview = {
  status: "approved" | "changes-requested"
  at: string
  summary: string
  rubrics: ReadonlyArray<{ key: RubricKey; level: RubricLevel; comment: string }>
  /** Hard block (changed tests or CI, secret in code, diff outside the ticket): red banner above the rubrics. */
  block?: { explanation: string }
}

/** Test data kept for the parts of the ticket screen that are not real yet: Ana's review, the AI tip and the chat with Kai. */
export type MockTicketDetail = {
  review: MockReview
  earlierReviews: ReadonlyArray<MockReview>
  aiTip: string
  chat: { messagesLeft: number; messages: ReadonlyArray<{ persona: PersonaKey; text: string }> }
}

export type StandupLine = { persona: PersonaKey; text: string }
export type MockStandup = { day: number; sprint: number; date: string; lines: ReadonlyArray<StandupLine> }

export type NoteKind = "strength" | "work-on"
export type MockNote = { id: string; persona: PersonaKey; kind: NoteKind; text: string; ticket: string; date: string }

export type MockRetro = {
  sprint: number
  name: string
  date: string
  days: number
  tiles: { closed: number; tries: number; questions: number }
  timeline: ReadonlyArray<{ day: number; ticket: string; tries: number }>
  remarks?: ReadonlyArray<StandupLine>
  workOnNext: string
}
