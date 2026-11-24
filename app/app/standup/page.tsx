import { getDashboardSession } from "@/lib/dashboard/session"
import { loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

/** Standups are not generated yet (RL-10): the empty state shows with the real day and sprint. */
export default async function StandupPage() {
  const session = await getDashboardSession()
  await reconcileForScreen(session.userId)
  const view = await loadSprintView(session.userId)
  const position = view ? { day: view.run.current_day, sprint: view.run.sprint_position } : null
  return <StandupScreen position={position} today={null} earlier={[]} />
}
