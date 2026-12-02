import { hasWorkToReset } from "@/lib/dashboard/ticket-commands"

type Loader = (userId: string) => Promise<{ tickets: ReadonlyArray<{ status: string }> } | null>

/**
 * Settings (RL-15): is there a ticket in work to start over? The ticket is the one `/app/ticket` opens by default (the first one that is
 * not done, as `currentTicket` in load-sprint; the last one when all are done). It is read only for the signed-in user: the loader gets
 * the session user id and nothing else. No project -> false.
 */
export async function hasTicketInWork(userId: string, load: Loader): Promise<boolean> {
  const view = await load(userId)
  if (!view) return false
  const ticket = view.tickets.find((t) => t.status !== "done") ?? view.tickets[view.tickets.length - 1]
  return ticket !== undefined && hasWorkToReset(ticket.status)
}
