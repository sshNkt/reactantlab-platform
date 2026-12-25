import { getDashboardSession } from "@/lib/dashboard/session"
import { currentTicket, loadSprintView, reconcileForScreen, type TicketItem } from "@/lib/dashboard/load-sprint"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { TicketLive } from "@/components/dashboard/ticket/ticket-live"
import { pickTicketFinale } from "@/lib/dashboard/ticket-finale"
import { ticketStatusOf } from "@/lib/dashboard/ticket-status"
import { TicketEmpty } from "@/components/dashboard/ticket/ticket-empty"
import { errorLine } from "@/lib/tickets/errors"
import { TICKET_LIMITS } from "@/lib/ai/config"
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
    // No project or no tickets yet: the title and a pointer to Home.
    return <TicketEmpty />
  }
  const index = view.tickets.indexOf(ticket)
  const opensAfter = ticket.status === "locked" ? (view.tickets[index - 1]?.code ?? null) : null
  // Without an AI key the chat block is hidden entirely. A locked ticket has no chat; a Done one keeps its history, read-only.
  const aiEnabled = chatEnabled()
  const chat = aiEnabled && ticket.status !== "locked" ? await loadChat(session.userId, ticket.id) : undefined
  const review = ticket.status !== "locked" && ticket.pr_number !== null ? await loadReview(session.userId, ticket) : undefined
  // RL-31: the same functions as the status endpoint, so the client starts without a request. Locked and done tickets are not followed.
  // RL-55: the client polls while a result is awaited (with reconcile) or while the PR can be merged (polling only, until the ticket is done).
  const status = ticketStatusOf(ticket, review?.state ?? { kind: "none" }, review?.recorded ?? true)
  const followed = ticket.status !== "locked" && ticket.status !== "done"
  // Known gap, accepted (RL-31 review): if `loadReview` fails the page counts the review as "none, recorded", while the endpoint may see
  // "pending", so polling may not start (under-polling) until the next load or tab return. It never loops: the client compares polls only with polls.
  // RL-55: no new reads; the same sprint view as above. Not for a ticket merged without passing tests (it is not Done).
  const finale = pickTicketFinale({
    ticket,
    current: currentTicket(view.tickets),
    sprintPosition: view.run.sprint_position,
    sprintDone: view.run.completed_at !== null,
  })
  return (
    <>
      {/* Invariant: `key` is the ticket run id. `TicketLive` keeps its state (last fingerprint, mode, in-flight check) per ticket, so
          moving between tickets (`/app/ticket?ticket=...`) must remount it; without the key the old ticket's state would carry over
          (a false refresh and "Results updated", or the new ticket not polled). */}
      {followed ? <TicketLive key={ticket.id} code={ticket.code} initialWaiting={status.waiting} initialAwaitingMerge={status.awaitingMerge} initialFingerprint={status.fingerprint} /> : null}
      <TicketScreen ticket={ticket} opensAfter={opensAfter} repo={view.run.repo} ticketPrefix={view.run.ticket_prefix} chat={chat} review={review} aiEnabled={aiEnabled} reviewLimit={TICKET_LIMITS.review} now={new Date()} finale={finale} sprintRun={{ id: view.run.id, position: view.run.sprint_position }} />
    </>
  )
}

/** The chat must not take the ticket page down: on a database error the block is simply not shown. */
async function loadChat(userId: string, ticketRunId: string) {
  try {
    return await loadChatView(createSupabaseChatStore(), userId, ticketRunId)
  } catch (error) {
    console.error(errorLine("chat load failed", error, "chat"))
    return undefined
  }
}

/** Like the chat: a failure of the review block does not take the ticket page down. Only narrow selects, never the comment of the PR or the reviewer notes. */
async function loadReview(userId: string, ticket: TicketItem) {
  try {
    return await loadReviewScreen(createSupabaseReviewStore(), userId, ticket)
  } catch (error) {
    console.error(errorLine("review load failed", error, "reviews"))
    return undefined
  }
}
