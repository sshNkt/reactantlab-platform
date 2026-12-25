import { dashboardCopy } from "@/lib/copy"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import type { ReviewScreen } from "@/lib/reviews/read"
import type { StepHint } from "./step-hint"
import { usableBranchOf } from "./ticket-commands"
import { currentReport, currentStepKey, type StepKey, type StepState } from "./ticket-view"

// RL-66 (ТЗ дашборд, «Карточка шага после push»). Pure: which card, framed hint or plain hint the PR, Tests and Merge steps show. No I/O.

export type StepCardId = 1 | 2 | 3 | 4 | 5

export type StepCardView =
  | { kind: "card"; id: StepCardId; title: string; text: string; commands: string[]; action: { label: string; href: string } | null }
  /** `code_review` ticket: the ordinary hint inside the frame of a card, without a title. */
  | { kind: "framed-hint"; stepKey: StepKey; hint: StepHint }
  /** The ordinary grey line (or nothing when the step has no hint). */
  | { kind: "hint" }

export type StepCardInput = {
  ticket: Pick<TicketItem, "type" | "status" | "code" | "branch" | "branchName" | "pr_number" | "head_sha" | "tests_result" | "merged_head_sha" | "merged_pr_number">
  steps: ReadonlyArray<{ key: StepKey; state: StepState }>
  /** What the ticket page shows as the notice under the steps (includes "merged without passing tests"). */
  notice: { text: string; hard: boolean } | null
  /** A PR merged without passing tests: the ticket is open again and has no PR. */
  mergedUnpassed: boolean
  review: Pick<ReviewScreen, "state" | "recorded" | "approvedOnGithub" | "earlier"> | undefined
  repoUrl: string | null
  aiEnabled: boolean
  /** Reviews per ticket run (`TICKET_LIMITS.review`, passed in by the page so this file stays pure). 0 = unknown: card 4 is not promised. */
  reviewLimit: number
  /** The ordinary hint of the current step (`stepHint`). */
  hint: StepHint | undefined
}

const HINT: StepCardView = { kind: "hint" }

function card(id: StepCardId, commands: string[] = [], action: { label: string; href: string } | null = null): StepCardView {
  const { title, text } = dashboardCopy.ticket.stepCard.cards[id - 1]
  return { kind: "card", id, title, text, commands, action }
}

/** What goes under the six steps in place of the plain hint. */
export function stepCardOf(input: StepCardInput): StepCardView {
  const { ticket, steps, notice, mergedUnpassed, review, repoUrl, aiEnabled, reviewLimit, hint } = input
  if (ticket.status === "locked" || ticket.status === "done") return HINT
  const key = currentStepKey(steps)
  if (key !== "pr" && key !== "tests" && key !== "merge") return HINT
  if (ticket.type === "code_review") return hint ? { kind: "framed-hint", stepKey: key, hint } : HINT

  const { stepCard } = dashboardCopy.ticket
  const state = steps.find((s) => s.key === key)?.state
  if (key === "pr") {
    if (mergedUnpassed) return HINT
    const branch = usableBranchOf(ticket.branch, ticket.branchName)
    const action = repoUrl && branch ? { label: stepCard.openPr, href: `${repoUrl}/compare/main...${branch}?expand=1` } : null
    return card(1, [], action)
  }
  if (key === "tests") {
    const report = currentReport(ticket)
    if (state === "current") return report === null ? card(2) : HINT
    if (state === "failed" && notice === null && report !== null && report.status === "failed" && !report.block_reason) {
      return card(3, stepCard.fixCommands(ticket.code))
    }
    return HINT
  }
  // merge: the report is green.
  // This head is already recorded as merged yet the ticket is not done (as `isAwaitingMerge`): merging again makes no sense.
  if (ticket.merged_head_sha !== null && ticket.merged_head_sha === ticket.head_sha) return HINT
  if (!review) return HINT
  const { state: cardState, recorded, approvedOnGithub, earlier } = review
  if (cardState.kind === "pending" || (cardState.kind === "none" && !recorded)) {
    // `earlier` holds only finished reviews of this run with their own analysis (no copies), and each of them was a successful AI call
    // that used up one of the per-ticket reviews. So `earlier.length >= reviewLimit` means the limit is surely spent and Ana will not
    // review this head: do not promise her comments. The reverse is unknown: `earlier` is capped, and the daily budget or a diff
    // that is too big (no review, no analysis recorded) cannot be seen from here.
    return aiEnabled && earlier.length < reviewLimit ? card(4) : HINT
  }
  if (cardState.kind === "approved" && approvedOnGithub) {
    const action = repoUrl && ticket.pr_number !== null ? { label: stepCard.openExisting, href: `${repoUrl}/pull/${ticket.pr_number}` } : null
    return card(5, [], action)
  }
  return HINT
}
