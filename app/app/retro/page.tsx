import { getDashboardSession } from "@/lib/dashboard/session"
import { reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { loadRetro } from "@/lib/retro/load"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function RetroPage() {
  const session = await getDashboardSession()
  await reconcileForScreen(session.userId)
  const data = await loadRetro(session.userId)
  return <RetroScreen data={data} />
}
