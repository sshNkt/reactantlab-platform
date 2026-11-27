import { TeamScreen } from "@/components/dashboard/team/team-screen"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadActiveNotes } from "@/lib/memory/store"
import { toMemoryNotes } from "@/lib/memory/view"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

/** The notes the team remembers about the signed-in user (RL-11): own, not deleted. */
export default async function TeamPage() {
  const session = await getDashboardSession()
  return <TeamScreen notes={toMemoryNotes(await loadActiveNotes(session.userId))} />
}
