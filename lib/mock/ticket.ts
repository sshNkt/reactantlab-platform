import { copy } from "@/lib/copy"
import { MOCK_NOW } from "./project"
import type { MockTicketDetail } from "./types"

const minutesAgo = (minutes: number) => new Date(MOCK_NOW.getTime() - minutes * 60_000).toISOString()

/** Test data for the review of Ana, the AI tip and the chat with Kai (not real yet). Texts: ТЗ "Тестовые данные" and the landing. */
export function mockTicketDetail(): MockTicketDetail {
  return {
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
    chat: {
      messagesLeft: 12,
      messages: [{ persona: "kai", text: copy.features.illustrations.kai }],
    },
  }
}
