import { dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { boardCards } from "@/lib/dashboard/ticket-view"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { Board } from "@/components/dashboard/board/board"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function BoardPage() {
  const session = await getDashboardSession()
  await reconcileForScreen(session.userId)
  const view = await loadSprintView(session.userId)
  return (
    <div className="flex flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.board}</PageTitle>
      <Board tickets={view ? boardCards(view.tickets) : []} />
    </div>
  )
}
