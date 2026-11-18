import { getDashboardSession } from "@/lib/dashboard/session"
import { loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function RetroPage() {
  const session = await getDashboardSession()
  await reconcileForScreen(session.userId)
  const view = await loadSprintView(session.userId)
  const finished = view !== null && view.tickets.length > 0 && view.tickets.every((t) => t.status === "done")
  return <RetroScreen finished={finished} />
}
