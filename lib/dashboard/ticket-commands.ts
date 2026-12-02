import { SAFE_BRANCH } from "@/lib/tickets/branch"

export type TicketCommand = { id: string; command: string }

/**
 * Commands of the ticket page. A `code_review` ticket (Kai opened the branch) fetches and switches to that branch instead of creating it
 * (the same text as the hint of the Push step); other types create the branch. `branch` is `tickets.branch_name`.
 */
export function ticketCommands(type: string, branch: string, repoUrl: string | null): TicketCommand[] {
  return [
    ...(repoUrl ? [{ id: "clone", command: `git clone ${repoUrl}.git` }] : []),
    type === "code_review" ? { id: "checkout", command: `git fetch origin && git switch ${branch}` } : { id: "checkout", command: `git checkout -b ${branch}` },
    { id: "push", command: `git push -u origin ${branch}` },
  ]
}

/** A ticket has work to reset while it is in progress or in review. */
export const hasWorkToReset = (status: string): boolean => status === "in_progress" || status === "in_review"

/** What the Commands panel shows for "Start this ticket over": the commands, the Kai's-PR note, or nothing (no work yet, done, locked). */
export type StartOver = { kind: "commands"; commands: TicketCommand[] } | { kind: "code_review" } | null

/**
 * Reset instruction (RL-15). Text only: nothing is written and GitHub is not called. The branch is `ticket_runs.branch` when it is a safe
 * ref name (the student may have used another name), else `tickets.branch_name`, as in `ticketCommands`.
 */
export function startOverOf(ticket: { type: string; status: string; branch: string | null; branchName: string }): StartOver {
  if (!hasWorkToReset(ticket.status)) return null
  if (ticket.type === "code_review") return { kind: "code_review" }
  // A name that starts with `-` would be read by git as an option.
  const usable = (b: string | null): b is string => b !== null && SAFE_BRANCH.test(b) && !b.startsWith("-")
  const branch = usable(ticket.branch) ? ticket.branch : usable(ticket.branchName) ? ticket.branchName : null
  if (branch === null) return null
  return {
    kind: "commands",
    commands: [
      { id: "fetch", command: "git fetch origin" },
      { id: "switch", command: `git switch ${branch}` },
      { id: "reset", command: "git reset --hard origin/main" },
      { id: "force-push", command: `git push --force-with-lease origin ${branch}` },
    ],
  }
}
