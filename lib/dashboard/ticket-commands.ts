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

/** A branch name that can go into a command or a URL: a safe ref name that git would not read as an option (not starting with `-`). */
export const isUsableBranch = (b: string | null): b is string => b !== null && SAFE_BRANCH.test(b) && !b.startsWith("-")

/** The branch for a command or a URL: the actual one if usable, else the ticket's `branchName` if usable, else null. */
export const usableBranchOf = (branch: string | null, branchName: string | null): string | null =>
  isUsableBranch(branch) ? branch : isUsableBranch(branchName) ? branchName : null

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
  const branch = usableBranchOf(ticket.branch, ticket.branchName)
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
