import { dashboardCopy } from "@/lib/copy"
import type { StepKey } from "./ticket-view"

export type StepHint = { text: string; command?: string }

/**
 * Hint under the steps for the current step; `branch` is `tickets.branch_name` of this ticket. Read has none.
 * A `code_review` ticket (`type`) has Kai's PR: Branch waits for it, Push fetches his branch, PR has no hint, Merge asks to approve.
 */
export function stepHint(key: StepKey | null, branch: string, type?: string): StepHint | undefined {
  const { ticket } = dashboardCopy
  if (type === "code_review") {
    switch (key) {
      case "branch":
        return { text: ticket.kaiHints.branch }
      case "push":
        return { text: ticket.kaiHints.push, command: `git fetch origin && git switch ${branch}` }
      case "pr":
        return undefined
      case "merge":
        return { text: ticket.kaiHints.merge }
      default:
        break
    }
  }
  switch (key) {
    case "branch":
      return { text: ticket.branchHint, command: `git checkout -b ${branch}` }
    case "push":
      return { text: ticket.pushHint, command: `git push -u origin ${branch}` }
    case "pr":
      return { text: ticket.prHint }
    case "tests":
      return { text: ticket.testsHint }
    case "merge":
      return { text: ticket.mergeHint }
    default:
      return undefined
  }
}
