import { dashboardCopy } from "@/lib/copy"
import { nowOf, type TicketDeps } from "./deps"
import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { GithubRateLimitError, logErrorDetailed } from "./errors"
import { DEFAULT_BRANCH } from "./github"
import { linkPullRequest } from "./link"
import type { Loop } from "./loop"
import { WORKING_STATUSES, type TicketRun } from "./types"

const { kaiPr } = dashboardCopy

/** ISO 8601 without milliseconds, rounded down to the second; null if `value` is not a date. */
export function commitDate(value: string | null): string | null {
  if (value === null) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
}

const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/** A code_review ticket in work that has no PR yet: Kai has to open one. */
const needsKaiPull = (t: TicketRun) => t.type === "code_review" && WORKING_STATUSES.includes(t.status) && t.pr_number === null && t.merged_pr_number === null

/** After a failure: one attempt to read the branch and record its real head if it differs from ours. Its own errors are swallowed: the caller rethrows the first one. */
async function recordActualHead(deps: TicketDeps, ticket: TicketRun, repo: Loop["repo"], commit: string): Promise<void> {
  try {
    // RL-25: the time of the observation is taken BEFORE the read.
    const observedAt = nowOf(deps)
    const actual = await deps.kai!.github.getBranchSha(repo, ticket.branch_name)
    if (actual !== null && actual !== commit) await deps.store.recordBranchHead(ticket.id, ticket.branch_name, actual, observedAt)
  } catch {
    // the original error is the one to report
  }
}

export type KaiOutcome = "skipped" | "created" | "existing" | "closed"

/**
 * Kai's PR for a `code_review` ticket (RL-14), in the student's repository, as the GitHub App: blobs -> tree on the current `main`
 * (files of Kai replace files with the same paths) -> commit by Kai -> branch `tickets.branch_name` -> PR `<CODE>: …` into main.
 * Idempotent, every step looks at what is there: the branch exists -> it is not created again (and not overwritten: the student may
 * have pushed to it); a PR of that branch exists (any state) -> it is reused, never a second one; a closed one is left closed.
 * After the PR exists it is linked to the ticket at once (the same code as for the webhook: step Branch, step PR, feed line "Kai opened PR #N");
 * the webhook of the PR and the reconcile then find it linked and change nothing.
 * The commit is deterministic: author = committer = Kai, both dates = `ticket.started_at` rounded down to the second, files sorted by path, parent =
 * the head of main read in the attempt; so concurrent attempts (webhook + reconcile) on one head of main make the same sha. If main moved
 * between them the shas can differ, and only one of them becomes the branch: therefore the head recorded as known is the one the branch
 * has after `createBranch` (re-read), not necessarily our commit. The commit sha is also recorded BEFORE the branch exists, as a guard
 * against the push webhook. A ticket without `started_at` gives an error (no commit is made): the date must be stable.
 * Known limit 1: for a few milliseconds (between recording the sha of the losing commit and recording the real head after `createBranch`)
 * a reconcile of a third process (`reconcileBranches`: it compares the recorded head with the sha and `aheadBy > 0`) could count Kai's
 * commit as a push of the student. RL-25 closes it: for a `code_review` branch the reconcile looks at the author of the head commit
 * (author and committer both the bot of our App: no push, only the head is recorded). The webhook is protected as before (the guard by the
 * recorded head, `handle-event.ts`, and `isOurApp` by sender).
 * If `createBranch` or the re-read fails, one more read of the ref is tried and the real head recorded (so no sha the branch does not point at
 * stays in the record); then the original error goes up. Two cases when that read fails too (for example a rate limit):
 * (a) the branch was not created: the next round repeats all steps, the commit is deterministic, nothing is lost;
 * (b) the branch was created, but re-reading or recording the real head failed: the next round skips the steps (the branch exists). If our
 * commit won, the record equals the head, no harm. If it lost (main moved between attempts) and our write landed after the winner's, the
 * record keeps a foreign sha, and the nearest reconcile counts a false Push once. Known limit (needs a race, a moved main and a failure together).
 * Without `deps.kai` nothing happens. Errors go up to the caller (`ensureKaiPulls` logs them: code and status only).
 */
export async function ensureKaiPull(deps: TicketDeps, loop: Loop, ticket: TicketRun): Promise<KaiOutcome> {
  const kai = deps.kai
  if (!kai || !needsKaiPull(ticket)) return "skipped"
  const { github } = kai
  const { repo } = loop
  const branch = ticket.branch_name

  if ((await github.getBranchSha(repo, branch)) === null) {
    const date = commitDate(ticket.started_at)
    if (date === null) throw new Error("ticket has no started_at: the commit date must be stable")
    const main = await github.getBranchSha(repo, DEFAULT_BRANCH)
    if (main === null) throw new Error("main branch not found")
    const files = [...(await kai.loadFiles())].sort(byPath)
    const [baseTree, author] = await Promise.all([github.getCommitTree(repo, main), github.identity(kaiPr.authorName)])
    const entries: { path: string; sha: string }[] = []
    for (const f of files) entries.push({ path: f.path, sha: await github.createBlob(repo, f.content) })
    const tree = await github.createTree(repo, baseTree, entries)
    const commit = await github.createCommit(repo, { message: kaiPr.commitMessage, tree, parent: main, author, date })
    // The head is recorded BEFORE the branch exists (the commit sha is known already): from the moment the branch is there, neither the push
    // webhook nor the reconcile can take Kai's commit for the student's push. If the branch was made by someone else meanwhile, the record
    // simply differs from its head and the reconcile treats that as a change, which is right.
    // RL-25 (order of the records of one branch): the record of our commit is dated BEFORE createBranch, the re-read after it is dated before its own read.
    await deps.store.recordBranchHead(ticket.id, branch, commit, nowOf(deps))
    try {
      await github.createBranch(repo, branch, commit)
      // Whoever won the race, the branch points at ONE commit: record that one (ours may have lost, then the record would be taken for the student's push).
      const observedAt = nowOf(deps)
      const actual = await github.getBranchSha(repo, branch)
      if (actual !== null && actual !== commit) await deps.store.recordBranchHead(ticket.id, branch, actual, observedAt)
    } catch (error) {
      await recordActualHead(deps, ticket, repo, commit)
      throw error
    }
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
      if (await logUnlessUserGone(error, loop.run.user_id, "kai")) return
      logErrorDetailed(`kai pr ${ticket.code} failed`, error)
    }
  }
}
