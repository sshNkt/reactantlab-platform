import { copy } from "@/lib/copy"
import type { MockStandup } from "./types"

export const mockStandup: MockStandup = {
  day: 2,
  sprint: 1,
  date: "2027-01-12",
  lines: [
    { persona: "ana", text: copy.how.standupLine },
    { persona: "kai", text: copy.how.standupLine2 },
    { persona: "noor", text: "Clients keep calling the salon to ask what's free. This fixes that." },
  ],
}

/** No approved past-standup texts yet: the "Earlier standups" block stays hidden. */
export const mockEarlierStandups: ReadonlyArray<MockStandup> = []
