import { getDashboardSession } from "@/lib/dashboard/session"
import { currentTicket, ensureStandupsForRun, loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { loadActiveNotes } from "@/lib/memory/store"
import { applyFromRetro, FROM_RETRO_DAY, FROM_RETRO_SPRINT, retroSourceText } from "@/lib/standup/from-retro"
import { loadStandups } from "@/lib/standup/store"
import { logError } from "@/lib/tickets/errors"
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
  const loaded = view ? await loadStandups(session.userId) : []
  const rows = applyFromRetro(loaded, await retroSource(session.userId, loaded))
  const { today, earlier } = splitStandups(rows, view ? (currentTicket(view.tickets)?.code ?? null) : null)
  const position = view ? { day: view.run.current_day, sprint: view.run.sprint_position } : null
  return (
    <>
      {today ? <MarkStandupRead /> : null}
      <StandupScreen position={position} today={today} earlier={earlier} />
    </>
  )
}

/** "From the retro" is read only when a Sprint 2 · Day 1 standup is among the rows; a failed read means no addendum, the screen goes on. */
async function retroSource(userId: string, rows: ReadonlyArray<{ sprint: number; day: number }>): Promise<string | null> {
  if (!rows.some((r) => r.sprint === FROM_RETRO_SPRINT && r.day === FROM_RETRO_DAY)) return null
  try {
    return retroSourceText(await loadActiveNotes(userId))
  } catch (error) {
    logError("retro addendum read failed", error, "standup")
    return null
  }
}
