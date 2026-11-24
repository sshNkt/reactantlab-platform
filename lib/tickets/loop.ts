import { splitRepoName, type RepoRef } from "./github"
import type { SprintRunCtx, TicketRun } from "./types"
import type { TicketDeps } from "./deps"
import { ensureTicketRuns } from "./start"

/** A sprint run with its ticket runs, as one event handler sees them. `tickets` is ordered by position. */
export type Loop = { run: SprintRunCtx; repo: RepoRef; repoUrl: string; tickets: TicketRun[] }

export const prUrl = (loop: Loop, pr: number) => `${loop.repoUrl}/pull/${pr}`

/**
 * Loads the ticket runs of a sprint run; a run that has none yet (created before P6, or the start was interrupted)
 * gets them here (catch-up on read). `repoFullName` (from the event) wins over the stored name: the repository may be renamed.
 */
export async function loadLoop(deps: TicketDeps, run: SprintRunCtx, repoFullName?: string | null): Promise<Loop | null> {
  const repo = splitRepoName(repoFullName) ?? splitRepoName(run.repo)
  if (!repo) {
    console.error("[tickets] sprint run has no valid repository name")
    return null
  }
  let tickets = await deps.store.listTicketRuns(run.id)
  if (tickets.length === 0) {
    await ensureTicketRuns(deps, run.id)
    tickets = await deps.store.listTicketRuns(run.id)
  }
  return { run, repo, repoUrl: `https://github.com/${repo.owner}/${repo.name}`, tickets }
}

export const byCode = (loop: Loop, code: string | null) => (code ? loop.tickets.find((t) => t.code === code) ?? null : null)
