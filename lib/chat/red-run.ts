import { dashboardCopy } from "@/lib/copy"
import type { ChatStore } from "./store"

/** Written once per ticket run (unique `(ticket_run_id, dedupe_key)`), whatever happens afterwards. */
export const TWO_RED_RUNS_KEY = "two_red_runs"

/** Red = status `failed`, the same sign the hook uses; rows written before `status` was stored fall back to passed < total. */
export const isRedRun = (r: { passed: number; total: number; status: string | null }): boolean => (r.status !== null ? r.status === "failed" : r.passed < r.total)

/**
 * "Two red runs in a row": the two newest counted runs of the ticket (feed rows `tests_result`, one per counted run, newest first)
 * both have status failed, so no green run is between them. Blocked runs, build failures and runs without a report
 * write other feed kinds and do not take part. Called after each counted red run; the database writes Kai's offer only the first time.
 * No AI, not counted in the limit of 15. True = this call added the message.
 */
export async function offerHelpAfterSecondRed(store: Pick<ChatStore, "recentTestRuns" | "addKaiNote">, ticketRunId: string, userId: string): Promise<boolean> {
  const runs = await store.recentTestRuns(ticketRunId, 2)
  if (runs.length < 2 || !runs.every(isRedRun)) return false
  return store.addKaiNote({ userId, ticketRunId, text: dashboardCopy.ticket.twoRedRuns, dedupeKey: TWO_RED_RUNS_KEY })
}
