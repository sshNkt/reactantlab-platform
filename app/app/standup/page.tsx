import { mockEarlierStandups, mockStandup } from "@/lib/mock"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"

export default function StandupPage() {
  return <StandupScreen today={mockStandup} earlier={mockEarlierStandups} />
}
