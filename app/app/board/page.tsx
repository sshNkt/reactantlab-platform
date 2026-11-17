import { dashboardCopy } from "@/lib/copy"
import { mockTickets } from "@/lib/mock"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { Board } from "@/components/dashboard/board/board"

export default function BoardPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.board}</PageTitle>
      <Board tickets={mockTickets} />
    </div>
  )
}
