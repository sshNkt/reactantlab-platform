import { dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { boardCards } from "@/lib/dashboard/ticket-view"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { Board } from "@/components/dashboard/board/board"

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
