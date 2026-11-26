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
