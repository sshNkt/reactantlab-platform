import { getDashboardSession } from "@/lib/dashboard/session"
import { currentTicket, loadSprintView, reconcileForScreen, type TicketItem } from "@/lib/dashboard/load-sprint"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { errorLine } from "@/lib/tickets/errors"
import { dashboardCopy } from "@/lib/copy"
import { chatEnabled } from "@/lib/chat/enabled"
import { loadChatView } from "@/lib/chat/load"
import { createSupabaseChatStore } from "@/lib/chat/store"
import { loadReviewScreen } from "@/lib/reviews/read"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"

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
  // Without an AI key the chat block is hidden entirely. A locked ticket has no chat; a Done one keeps its history, read-only.
  const chat = chatEnabled() && ticket.status !== "locked" ? await loadChat(ticket.id) : undefined
  const review = ticket.status !== "locked" && ticket.pr_number !== null ? await loadReview(ticket) : undefined
  return <TicketScreen ticket={ticket} opensAfter={opensAfter} repo={view.run.repo} ticketPrefix={view.run.ticket_prefix} chat={chat} review={review} now={new Date()} />
}

/** The chat must not take the ticket page down: on a database error the block is simply not shown. */
async function loadChat(ticketRunId: string) {
  try {
    return await loadChatView(createSupabaseChatStore(), ticketRunId)
  } catch (error) {
    console.error(errorLine("chat load failed", error, "chat"))
    return undefined
  }
}

/** Like the chat: a failure of the review block does not take the ticket page down. Only narrow selects, never the comment of the PR or the reviewer notes. */
async function loadReview(ticket: TicketItem) {
  try {
    return await loadReviewScreen(createSupabaseReviewStore(), ticket)
  } catch (error) {
    console.error(errorLine("review load failed", error, "reviews"))
    return undefined
  }
}
