import { unstable_rethrow } from "next/navigation"
import type { ReviewCardState } from "@/lib/reviews/screen"
import { errorLine } from "@/lib/tickets/errors"
import { ticketStatusOf, type TicketStatusRun } from "./ticket-status"

/** RL-31: the read-only status endpoint, without I/O of its own (the session and the store are passed in). */

/** `SLOT-101`: prefix of capitals and a number. Anything else is refused before the database is touched. */
export const TICKET_CODE = /^[A-Z]{2,10}-\d{1,4}$/

/** Read-only by construction: no method writes, and none starts a reconcile. */
export interface TicketStatusStore {
  /** The ticket run with this code in the sprint run the page shows (active, else the last completed one), or null (not theirs, unknown, no run). */
  findTicketRun(userId: string, code: string): Promise<{ id: string; run: TicketStatusRun } | null>
  /** The card state of Ana's review of this head commit (narrow columns, never the text); null = no review row for this head yet. */
  reviewStateForHead(userId: string, ticketRunId: string, headSha: string): Promise<ReviewCardState | null>
}

export type TicketStatusDeps = {
  /** Id of the signed-in user, or null without a valid session. */
  getUserId(): Promise<string | null>
  store: TicketStatusStore
}

const HEADERS = { "Cache-Control": "no-store" }
const reply = (status: number, body: unknown): Response => Response.json(body, { status, headers: HEADERS })

export async function handleTicketStatus(request: Request, deps: TicketStatusDeps): Promise<Response> {
  try {
    const userId = await deps.getUserId()
    if (!userId) return reply(401, { error: "unauthorized" })
    const code = new URL(request.url).searchParams.get("ticket")
    if (code === null || !TICKET_CODE.test(code)) return reply(400, { error: "invalid ticket" })
    const found = await deps.store.findTicketRun(userId, code)
    if (!found) return reply(404, { error: "not found" })
    const { run } = found
    const looked = run.status !== "locked" && run.pr_number !== null && run.head_sha !== null
    const state = looked ? await deps.store.reviewStateForHead(userId, found.id, run.head_sha as string) : null
    // Not looked up (locked, no PR): waiting is false anyway, so "recorded" is moot.
    return reply(200, ticketStatusOf(run, state ?? { kind: "none" }, !looked || state !== null))
  } catch (error) {
    // Next signals (dynamic rendering during prerender, redirect, not-found) travel as thrown errors and must not be answered as a failure.
    // https://nextjs.org/docs/app/api-reference/functions/unstable_rethrow
    unstable_rethrow(error)
    console.error(errorLine("ticket status failed", error, "ticket-status"))
    return reply(500, { error: "server error" })
  }
}
