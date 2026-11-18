import { mockNotes } from "@/lib/mock"
import { TeamScreen } from "@/components/dashboard/team/team-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default function TeamPage() {
  return <TeamScreen notes={mockNotes} />
}
