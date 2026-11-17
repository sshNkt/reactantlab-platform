import { mockNotes } from "@/lib/mock"
import { TeamScreen } from "@/components/dashboard/team/team-screen"

export default function TeamPage() {
  return <TeamScreen notes={mockNotes} />
}
