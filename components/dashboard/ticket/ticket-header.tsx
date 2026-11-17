import { dashboardCopy } from "@/lib/copy"
import type { TicketTypeKey, UiStatus } from "@/lib/dashboard/ticket-view"
import { TicketStatusLabel } from "@/components/dashboard/shared/ticket-status-label"
import { PageTitle } from "@/components/dashboard/shared/page-title"

export function TicketHeader({ ticket }: { ticket: { code: string; title: string; type: TicketTypeKey; status: UiStatus } }) {
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-mono text-ink-muted">{ticket.code}</span>
        <span className="rounded-sm border border-border px-2 py-1 text-caption text-ink-muted">
          {dashboardCopy.board.types[ticket.type]}
        </span>
        <TicketStatusLabel status={ticket.status} />
      </div>
      {/* The page title is the nav item name (Ticket); the ticket title follows as h2. */}
      <PageTitle>{dashboardCopy.nav.ticket}</PageTitle>
      <h2 className="text-h2 text-ink">{ticket.title}</h2>
    </header>
  )
}
