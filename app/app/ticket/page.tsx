import { getDashboardSession } from "@/lib/dashboard/session"
import { currentTicket, loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { mockTicketDetail } from "@/lib/mock"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { dashboardCopy } from "@/lib/copy"

type Props = { searchParams: Promise<{ ticket?: string | string[] }> }

/** `/app/ticket` shows the current ticket; `/app/ticket?ticket=SLOT-102` a given one of the user's sprint (unknown code -> current). */
/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function TicketPage({ searchParams }: Props) {
  const session = await getDashboardSession()
  const { ticket: requested } = await searchParams
  await reconcileForScreen(session.userId)
  const view = await loadSprintView(session.userId)
  const code = typeof requested === "string" ? requested : null
  const ticket = view ? (view.tickets.find((t) => t.code === code) ?? currentTicket(view.tickets)) : null
  if (!view || !ticket) {
    // No project or no tickets yet: nothing to show on this screen beyond its title.
    return <PageTitle>{dashboardCopy.nav.ticket}</PageTitle>
  }
  const index = view.tickets.indexOf(ticket)
  const opensAfter = ticket.status === "locked" ? (view.tickets[index - 1]?.code ?? null) : null
  return <TicketScreen ticket={ticket} opensAfter={opensAfter} repo={view.run.repo} stub={mockTicketDetail()} />
}
