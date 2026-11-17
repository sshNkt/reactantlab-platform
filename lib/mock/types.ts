// Types of the dashboard test data. Real data replaces the mocks screen by screen.
export type PersonaKey = "ana" | "kai" | "noor"
export type TicketStatus = "todo" | "in-progress" | "in-review" | "done"
export type TicketType = "bug-fix" | "feature" | "code-review"
export type TestsState = "passed" | "failed" | "running"

export type MockTicket = {
  code: string
  title: string
  type: TicketType
  status: TicketStatus
  /** Test state of the PR; null while there is no PR. */
  tests: TestsState | null
  /** Code of the ticket that has to be merged first; set while the ticket is locked. */
  opensAfter: string | null
}

export type MockSprint = { number: number; day: number }

export type FeedEvent = { id: string; text: string; href: string; at: string }

export type StepState = "done" | "current" | "failed" | "todo"
export type StepKey = "read" | "branch" | "push" | "pr" | "tests" | "merge"
export type MockStep = { key: StepKey; state: StepState }

export type CriterionResult = "not-run" | "passed" | "failed"
export type MockCriterion = { text: string; result: CriterionResult; detail?: string }
export type MockTestRun = { time: string; attempt: number; logsHref: string }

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

export type MockTicketDetail = {
  ticket: MockTicket
  steps: ReadonlyArray<MockStep>
  description: string
  specLink: string
  criteria: ReadonlyArray<MockCriterion>
  testRun: MockTestRun
  pr: { number: number; href: string; branch: string }
  review: MockReview
  earlierReviews: ReadonlyArray<MockReview>
  aiTip: string
  commands: ReadonlyArray<{ id: string; command: string }>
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
