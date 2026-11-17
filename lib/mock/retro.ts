import type { MockRetro } from "./types"

export const mockRetro: MockRetro = {
  sprint: 1,
  name: "First booking, end to end",
  date: "2027-01-14",
  days: 3,
  tiles: { closed: 3, tries: 5, questions: 7 },
  timeline: [
    { day: 1, ticket: "SLOT-101", tries: 1 },
    { day: 2, ticket: "SLOT-102", tries: 2 },
    { day: 3, ticket: "SLOT-103", tries: 2 },
  ],
  remarks: [
    { persona: "ana", text: "Three tickets merged, all through review." },
    { persona: "kai", text: "You asked fewer questions by SLOT-103." },
    { persona: "noor", text: "Clients can book a slot now. That's the first real feature." },
  ],
  workOnNext: "Next: write the edge case first",
}
