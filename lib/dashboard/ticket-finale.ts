import { sprintEndStep, type NextStep } from "./next-step"
import type { TicketStatus } from "@/lib/tickets/types"

/** The finale block of a Done ticket (RL-55): the current ticket is next, or the sprint-end step of Home (states 9, 10). */
export type TicketFinale = { key: "next-ticket"; done: string; next: string } | Extract<NextStep, { key: "retro" | "done" }>

export type TicketFinaleInput = {
  /** The ticket on the page. */
  ticket: { code: string; status: TicketStatus }
  /** The ticket the student is on now (`currentTicket`); null when there is none. */
  current: { code: string; status: TicketStatus } | null
  sprintPosition: number
  /** The sprint run is completed (every ticket merged). */
  sprintDone: boolean
}

/**
 * Which finale to show under the steps. Only a ticket in Done (merged with green tests) has one; a ticket merged without passing
 * tests stays open and a blocked one is not Done, so neither gets it. Any merged ticket gets it, not only the last: the button
 * always leads to what is current now. No current ticket (the sprint is done) -> the same step as Home.
 */
export function pickTicketFinale({ ticket, current, sprintPosition, sprintDone }: TicketFinaleInput): TicketFinale | null {
  if (ticket.status !== "done") return null
  if (sprintDone) return sprintEndStep(sprintPosition)
  // Not done sprint without an open ticket would be a data gap: show nothing rather than link a ticket to itself.
  // A locked current ticket is a data gap too: the button must not lead to a closed ticket.
  if (!current || current.status === "done" || current.status === "locked") return null
  return { key: "next-ticket", done: ticket.code, next: current.code }
}
