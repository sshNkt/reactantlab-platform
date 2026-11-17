import { copy } from "@/lib/copy"
import { mockRepo, mockTickets, MOCK_NOW } from "./project"
import type { MockTicketDetail } from "./types"

const minutesAgo = (minutes: number) => new Date(MOCK_NOW.getTime() - minutes * 60_000).toISOString()

/** SLOT-102 in the "tests failed, changes requested" state. Texts: ТЗ "Тестовые данные" and the landing. */
export function mockTicketDetail(login: string): MockTicketDetail {
  const repo = mockRepo(login)
  const branch = "slot-102-free-slots"
  return {
    ticket: mockTickets[1],
    steps: [
      { key: "read", state: "done" },
      { key: "branch", state: "done" },
      { key: "push", state: "done" },
      { key: "pr", state: "done" },
      { key: "tests", state: "failed" },
      { key: "merge", state: "todo" },
    ],
    description: copy.how.ticketDescription,
    specLink: copy.how.ticketSpec,
    criteria: [
      { text: copy.how.ticketCriteria[0], result: "passed" },
      { text: copy.how.ticketCriteria[1], result: "passed" },
      { text: copy.how.ticketCriteria[2], result: "failed", detail: "expected 9 slots, got 10" },
    ],
    testRun: { time: "14:32", attempt: 2, logsHref: `https://github.com/${repo}/actions` },
    pr: { number: 3, href: `https://github.com/${repo}/pull/3`, branch },
    review: {
      status: "changes-requested",
      at: minutesAgo(35),
      summary: "The slot query is clean. Breaks are not handled yet, so one slot too many comes back.",
      rubrics: [
        { key: "edgeCases", level: "attention", comment: "A break in the middle of the day is not subtracted." },
        { key: "structure", level: "good", comment: "The query and the screen are split cleanly." },
        { key: "readability", level: "good", comment: "Names say what they hold." },
        { key: "robustness", level: "improve", comment: "An empty working day returns an error." },
        { key: "fitsCodebase", level: "good", comment: "Follows the existing handler layout." },
      ],
    },
    earlierReviews: [
      {
        status: "changes-requested",
        at: minutesAgo(120),
        summary: "Working hours are read, but booked times still show up.",
        rubrics: [
          { key: "edgeCases", level: "improve", comment: "Booked times are not filtered out." },
          { key: "structure", level: "good", comment: "Easy to follow." },
          { key: "readability", level: "good", comment: "Clear names." },
          { key: "robustness", level: "good", comment: "Inputs are checked." },
          { key: "fitsCodebase", level: "good", comment: "Matches the existing style." },
        ],
      },
    ],
    aiTip: "Paste the spec section into your assistant first, then ask for the edge cases before any code.",
    commands: [
      { id: "clone", command: `git clone https://github.com/${repo}.git` },
      { id: "checkout", command: `git checkout -b ${branch}` },
      { id: "push", command: `git push -u origin ${branch}` },
    ],
    chat: {
      messagesLeft: 12,
      messages: [{ persona: "kai", text: copy.features.illustrations.kai }],
    },
  }
}
