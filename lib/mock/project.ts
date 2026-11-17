import type { FeedEvent, MockSprint, MockTicket } from "./types"

/** Fixed "now" of the mocks: keeps prerendered output and relative times stable. */
export const MOCK_NOW = new Date("2027-01-12T15:00:00Z")

const minutesAgo = (minutes: number) => new Date(MOCK_NOW.getTime() - minutes * 60_000).toISOString()

export const mockRepo = (login: string) => `reactantlab-dev/slotly-${login}`

export const mockSprint: MockSprint = { number: 1, day: 2 }

export const mockTickets: ReadonlyArray<MockTicket> = [
  { code: "SLOT-101", title: "Fix a bug left by the last developer", type: "bug-fix", status: "done", tests: "passed", opensAfter: null },
  { code: "SLOT-102", title: "Show free time slots", type: "feature", status: "in-progress", tests: "failed", opensAfter: null },
  { code: "SLOT-103", title: "Create a booking", type: "feature", status: "todo", tests: null, opensAfter: "SLOT-102" },
]

/** Feed rows, newest first. Texts follow the event table in ТЗ дашборд. */
export function mockEvents(login: string): ReadonlyArray<FeedEvent> {
  const repo = mockRepo(login)
  const pr = `https://github.com/${repo}/pull/3`
  return [
    { id: "e8", text: "Kai noted: you skip edge cases with dates", href: "/app/team", at: minutesAgo(12) },
    { id: "e7", text: "Ana requested changes on SLOT-102", href: pr, at: minutesAgo(35) },
    { id: "e6", text: "Tests: 2 of 3 passed on SLOT-102", href: "/app/ticket", at: minutesAgo(50) },
    { id: "e5", text: "You opened PR #3 for SLOT-102", href: pr, at: minutesAgo(65) },
    { id: "e4", text: "Ana posted today's standup", href: "/app/standup", at: minutesAgo(190) },
    { id: "e3", text: "SLOT-101 merged · ticket done", href: "/app/board", at: minutesAgo(1500) },
    { id: "e2", text: `You joined ${repo}`, href: `https://github.com/${repo}`, at: minutesAgo(1560) },
    { id: "e1", text: `Sprint ${mockSprint.number} started`, href: "/app/board", at: minutesAgo(1600) },
  ]
}

