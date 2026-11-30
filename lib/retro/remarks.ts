import { dashboardCopy } from "@/lib/copy"
import type { PersonaKey } from "@/lib/dashboard/types"
import { finalLevels } from "@/lib/memory/rules"
import { toRemarks } from "@/lib/reviews/rubrics"

const { remarks, duration } = dashboardCopy.retro

/** Red runs on one ticket from which Kai's first reply applies (same number as the note `red_runs` of RL-11). */
export const KAI_MANY_RED_RUNS = 3

/** What the replies need to know about one ticket of the sprint. */
export type RemarkTicket = {
  code: string
  /** `tickets.position`. */
  position: number
  /** `tickets.type`; a `code_review` ticket (PR of Kai) does not count for Kai's reply, as in the memory of RL-11. */
  type: string
  /** Counted grade runs of the ticket with status failed (blocked, error and no_report runs are not counted). */
  redRuns: number
  /** The ticket has a final review of Ana (the AI one, at the merged head); only then `firstReviewHadNotes` is set. */
  hasFinalReview: boolean
  /** Ana's first review of the ticket had remarks (`rubric_scores.remarks` not empty). */
  firstReviewHadNotes: boolean
  /** A review of the ticket was blocked for changed test or CI files (`block_reason = tests_or_ci_modified`). */
  blocked: boolean
}

export type RemarksInput = { sprintPosition: number; days: number; tickets: ReadonlyArray<RemarkTicket> }
export type TeamRemark = { persona: PersonaKey; text: string }

const byPosition = (a: RemarkTicket, b: RemarkTicket): number => a.position - b.position

/** Ana: block, then first review with notes, then all first reviews clean, then no review of hers at all. Only tickets with a final review count, except for the block. */
export function anaRemark(tickets: ReadonlyArray<RemarkTicket>): string {
  const blocked = [...tickets].filter((t) => t.blocked).sort(byPosition)[0]
  if (blocked) return remarks.ana.blocked(blocked.code)
  const reviewed = [...tickets].filter((t) => t.hasFinalReview).sort(byPosition)
  const withNotes = reviewed.find((t) => t.firstReviewHadNotes)
  if (withNotes) return remarks.ana.fixed(withNotes.code)
  return reviewed.length > 0 ? remarks.ana.clean : remarks.ana.none
}

/** Kai (tickets of type code_review are left out): a ticket with 3+ red runs (the most; on a tie the smaller position), else red runs in total (1 has its own text), else none. */
export function kaiRemark(all: ReadonlyArray<RemarkTicket>): string {
  const tickets = all.filter((t) => t.type !== "code_review")
  const worst = [...tickets].sort((a, b) => b.redRuns - a.redRuns || a.position - b.position)[0]
  if (worst && worst.redRuns >= KAI_MANY_RED_RUNS) return remarks.kai.many(worst.code, worst.redRuns)
  const total = tickets.reduce((sum, t) => sum + t.redRuns, 0)
  if (total === 1) return remarks.kai.one
  return total > 1 ? remarks.kai.some(total) : remarks.kai.none
}

/** Noor: one text per sprint; a sprint without a text gives none. */
export function noorRemark(sprintPosition: number, days: number): string | null {
  const text = sprintPosition === 1 ? remarks.noor[1] : sprintPosition === 2 ? remarks.noor[2] : null
  return text ? text(duration(days)) : null
}

/** The replies of the team on the retro, in the order Ana, Kai, Noor. Computed on display, never stored. */
export function buildRemarks(input: RemarksInput): TeamRemark[] {
  const noor = noorRemark(input.sprintPosition, input.days)
  return [
    { persona: "ana", text: anaRemark(input.tickets) },
    { persona: "kai", text: kaiRemark(input.tickets) },
    ...(noor ? [{ persona: "noor" as const, text: noor }] : []),
  ]
}

export type ReviewFactRow = {
  ticketRunId: string
  headSha: string
  status: string
  aiOutcome: string | null
  blockReason: string | null
  rubricScores: unknown
  createdAt: string
  id: string
}
export type ReviewFactRun = { ticketRunId: string; headSha: string | null }
export type ReviewFacts = { hasFinalReview: boolean; firstReviewHadNotes: boolean; blocked: boolean }

/** A review that Ana wrote: finished, the AI part ok or reused, a valid version 1 record (same test as the final review of RL-11, without the head). */
const isAnaReview = (r: ReviewFactRow): boolean => r.status === "done" && (r.aiOutcome === "ok" || r.aiOutcome === "reused") && finalLevels(r.rubricScores) !== null

/**
 * Reviews of the tickets of a sprint -> per ticket run: does it have a final review (an Ana review at the merged head), did the FIRST
 * Ana review (the oldest by `created_at`, then id) have remarks, was a review blocked for test/CI changes.
 * "Notes" = `rubric_scores.remarks` of that review is not empty (the list the PR comment is built from; a Needs attention level always has one).
 * A ticket without a final review of Ana (a PR by Kai, no AI review) is skipped.
 */
export function reviewFacts(runs: ReadonlyArray<ReviewFactRun>, reviews: ReadonlyArray<ReviewFactRow>): Map<string, ReviewFacts> {
  const out = new Map<string, ReviewFacts>()
  for (const run of runs) {
    const own = reviews.filter((r) => r.ticketRunId === run.ticketRunId)
    const ana = own.filter(isAnaReview).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    const hasFinalReview = run.headSha !== null && ana.some((r) => r.headSha === run.headSha)
    const first = ana[0]
    const notes = first ? toRemarks((first.rubricScores as { remarks?: unknown }).remarks).length > 0 : false
    out.set(run.ticketRunId, { hasFinalReview, firstReviewHadNotes: hasFinalReview && notes, blocked: own.some((r) => r.blockReason === "tests_or_ci_modified") })
  }
  return out
}
