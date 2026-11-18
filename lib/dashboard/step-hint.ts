import { dashboardCopy } from "@/lib/copy"
import type { StepKey } from "./ticket-view"

export type StepHint = { text: string; command?: string }

/** Hint under the steps for the current step; `branch` is `tickets.branch_name` of this ticket. Read has none. */
export function stepHint(key: StepKey | null, branch: string): StepHint | undefined {
  const { ticket } = dashboardCopy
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
