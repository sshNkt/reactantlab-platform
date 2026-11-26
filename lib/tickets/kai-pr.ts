import { dashboardCopy } from "@/lib/copy"
import type { TicketDeps } from "./deps"
import { GithubRateLimitError, logErrorDetailed } from "./errors"
import { DEFAULT_BRANCH } from "./github"
import { linkPullRequest } from "./link"
import type { Loop } from "./loop"
import { WORKING_STATUSES, type TicketRun } from "./types"

const { kaiPr } = dashboardCopy

/** A code_review ticket in work that has no PR yet: Kai has to open one. */
const needsKaiPull = (t: TicketRun) => t.type === "code_review" && WORKING_STATUSES.includes(t.status) && t.pr_number === null && t.merged_pr_number === null

export type KaiOutcome = "skipped" | "created" | "existing" | "closed"

/**
 * Kai's PR for a `code_review` ticket (RL-14), in the student's repository, as the GitHub App: blobs -> tree on the current `main`
 * (files of Kai replace files with the same paths) -> commit by Kai -> branch `tickets.branch_name` -> PR `<CODE>: …` into main.
 * Idempotent, every step looks at what is there: the branch exists -> it is not created again (and not overwritten: the student may
 * have pushed to it); a PR of that branch exists (any state) -> it is reused, never a second one; a closed one is left closed.
 * After the PR exists it is linked to the ticket at once (the same code as for the webhook: step Branch, step PR, feed line "Kai opened PR #N");
 * the webhook of the PR and the reconcile then find it linked and change nothing.
 * The head of Kai's commit is recorded as the known head of the branch, so that neither the push webhook nor the reconcile takes it for the student's push.
 * Without `deps.kai` nothing happens. Errors go up to the caller (`ensureKaiPulls` logs them: code and status only).
 */
export async function ensureKaiPull(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<KaiOutcome> {
  const kai = deps.kai
  if (!kai || !needsKaiPull(ticket)) return "skipped"
  const { github } = kai
  const { repo } = loop
  const branch = ticket.branch_name

  if ((await github.getBranchSha(repo, branch)) === null) {
    const main = await github.getBranchSha(repo, DEFAULT_BRANCH)
    if (main === null) throw new Error("main branch not found")
    const files = await kai.loadFiles()
    const [baseTree, author] = await Promise.all([github.getCommitTree(repo, main), github.identity(kaiPr.authorName)])
    const entries: { path: string; sha: string }[] = []
    for (const f of files) entries.push({ path: f.path, sha: await github.createBlob(repo, f.content) })
    const tree = await github.createTree(repo, baseTree, entries)
    const commit = await github.createCommit(repo, { message: kaiPr.commitMessage, tree, parent: main, author })
    // The head is recorded BEFORE the branch exists (the commit sha is known already): from the moment the branch is there, neither the push
    // webhook nor the reconcile can take Kai's commit for the student's push. If the branch was made by someone else meanwhile, the record
    // simply differs from its head and the reconcile treats that as a change, which is right.
    await deps.store.recordBranchHead(ticket.id, branch, commit)
    await github.createBranch(repo, branch, commit)
  }

  let pull = await github.findPullByHead(repo, branch)
  let outcome: KaiOutcome = "existing"
  if (!pull) {
    try {
      const number = await github.createPull(repo, { title: kaiPr.title(ticket.code), body: kaiPr.body.join("\n"), head: branch, base: DEFAULT_BRANCH })
      pull = await deps.gh.getPull(repo, number)
      outcome = "created"
    } catch (error) {
      // 422: a PR of this branch exists (a second run opened it a moment ago): take that one. Anything else, or no PR to be found, is an error.
      if ((error as { status?: unknown } | null)?.status !== 422) throw error
      pull = await github.findPullByHead(repo, branch)
      if (!pull) throw error
    }
  }
  // A closed PR stays closed (the student closed it; he can reopen it): nothing to link.
  if (!pull || pull.state !== "open") return pull ? "closed" : outcome
  const fresh = { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }
  await linkPullRequest(deps, fresh, pull, true)
  console.info(`[tickets] kai pr #${pull.number} for ${ticket.code}: ${outcome}`)
  return outcome
}

/**
 * Every code_review ticket in work of the run that has no PR gets Kai's one (`ensureKaiPull`). Called after an event that can open a ticket
 * (a merge, a late green run) and from the reconcile as the repeat. A failure of one ticket is logged (code and status), never thrown, except
 * the GitHub rate limit, which stops the round like everywhere else in the loop.
 */
export async function ensureKaiPulls(deps: TicketDeps, loop: Loop): Promise<void> {
  if (!deps.kai) return
  const tickets = (await deps.store.listTicketRuns(loop.run.id)).filter(needsKaiPull)
  for (const ticket of tickets) {
    try {
      await ensureKaiPull(deps, { ...loop, tickets: await deps.store.listTicketRuns(loop.run.id) }, ticket)
    } catch (error) {
      if (error instanceof GithubRateLimitError) throw error
      logErrorDetailed(`kai pr ${ticket.code} failed`, error)
    }
  }
}
