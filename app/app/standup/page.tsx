import { getDashboardSession } from "@/lib/dashboard/session"
import { currentTicket, ensureStandupsForRun, loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { loadStandups } from "@/lib/standup/store"
import { splitStandups } from "@/lib/standup/view"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"
import { MarkStandupRead } from "@/components/dashboard/standup/mark-standup-read"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

/**
 * Today's standup (the ticket being worked on) and the earlier ones. A run whose ticket opened before standups existed gets its
 * standup here (fallback, idempotent). Opening the screen sets `read_at` (client effect -> server action).
 */
export default async function StandupPage() {
  const session = await getDashboardSession()
  await reconcileForScreen(session.userId)
  const view = await loadSprintView(session.userId)
  if (view && view.run.completed_at === null) await ensureStandupsForRun(view.run.id)
  const rows = view ? await loadStandups(session.userId) : []
  const { today, earlier } = splitStandups(rows, view ? (currentTicket(view.tickets)?.code ?? null) : null)
  const position = view ? { day: view.run.current_day, sprint: view.run.sprint_position } : null
  return (
    <>
      {today ? <MarkStandupRead /> : null}
      <StandupScreen position={position} today={today} earlier={earlier} />
    </>
  )
}
