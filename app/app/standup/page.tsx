import { mockEarlierStandups, mockStandup } from "@/lib/mock"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default function StandupPage() {
  return <StandupScreen today={mockStandup} earlier={mockEarlierStandups} />
}
