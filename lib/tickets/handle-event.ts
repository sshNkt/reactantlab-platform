import { GRADED_EVENT } from "./github"
import { branchName, ticketCodeOfBranch } from "./branch"
import type { TicketDeps } from "./deps"
import { recordBranchPush } from "./push"
import { isGradeWorkflowPath, processGradeRunEvent } from "./grade"
import { byCode, loadLoop, type Loop } from "./loop"
import { isOurApp } from "./kai-author"
import { ensureKaiPulls } from "./kai-pr"
import { withFreshPull } from "./observed"
import { applyPullState } from "./sync-pull"
import { ensureStandupsSafe } from "./standups"
import { int, obj, str, type Obj } from "./payload"

/**
 * Entry point for the repository events of a user's sprint repository: push, pull_request, workflow_run.
 * Only the run found by `repository.id` is touched; an unknown or finished repository is logged and ignored.
 * Payloads and secrets are never logged: only event names, PR numbers and ticket codes.
 */
export async function handleTicketEvent(deps: TicketDeps, event: string, action: string | null, payload: Obj): Promise<void> {
  if (event !== "push" && event !== "pull_request" && event !== "workflow_run") return
  const repository = obj(payload.repository)
  const repoId = int(repository.id)
  if (repoId === null) return
  const run = await deps.store.findActiveSprintRun(repoId)
  if (!run) {
    console.info(`[tickets] ${event}: no active sprint run for this repository`)
    return
  }
  const loop = await loadLoop(deps, run, str(repository.full_name))
  if (!loop) return

  if (event === "push") return handlePush(deps, loop, payload)
  if (event === "pull_request") await handlePullRequestEvent(deps, loop, action, obj(payload.pull_request))
  else await handleWorkflowRun(deps, loop, action, obj(payload.workflow_run))
  // A merge (or a late green run) may have opened a code_review ticket: Kai opens his PR there (idempotent, a no-op without one to open).
  await ensureKaiPulls(deps, loop)
  // A merge opened the next ticket: its standup (idempotent). A failure must not fail the event.
  await ensureStandupsSafe(deps, loop.run.id)
}

/**
 * push: branch `<prefix>-NNN-…` of an unlocked ticket. First time -> step Branch (branch, branch_pushed_at) and the feed line;
 * a push with commits -> step Push (latest time); open -> in_progress. A deleted branch only drops its record in branch_heads. Other branches, locked/done tickets: ignored.
 */
async function handlePush(deps: TicketDeps, loop: Loop, payload: Obj): Promise<void> {
  const ref = str(payload.ref)
  if (!ref) return
  const ticket = byCode(loop, ticketCodeOfBranch(loop.tickets, ref, loop.run.ticket_prefix))
  if (!ticket || !(ticket.status === "open" || ticket.status === "in_progress" || ticket.status === "in_review")) return

  const branch = branchName(ref)
  if (payload.deleted === true) {
    // The branch is gone: its record goes too (sha null), so that the same branch created again at the same commit is a push.
    await deps.store.recordBranchHead(ticket.id, branch, null)
    return
  }
  const hasCommits = Array.isArray(payload.commits) && payload.commits.length > 0
  const after = str(payload.after)
  const realAfter = after !== null && REAL_SHA.test(after) && !/^0+$/.test(after) ? after : null
  // A push by OUR App (Kai creating his branch) is not the student's Push: no steps, no feed line. Only the head is remembered,
  // so that the reconcile does not find that commit as "changed" and count it. The sender is compared with the bot user of our App
  // (`sender.id`, `sender.login`; another bot's push counts as a push): https://docs.github.com/en/webhooks/webhook-events-and-payloads#push (common property `sender`).
  const sender = obj(payload.sender)
  // Safeguard independent of who the sender is: the head that is recorded for the branch already (Kai's commit, written before the
  // branch was created) is not a new push. The reconcile skips an unchanged head the same way (reconcileBranches).
  if (ticket.type === "code_review" && realAfter !== null && ticket.branch_heads[branch] === realAfter) return
  if (ticket.type === "code_review" && (await isOurApp(deps, { id: int(sender.id), login: str(sender.login) }))) {
    if (realAfter !== null) await deps.store.recordBranchHead(ticket.id, branch, realAfter)
    return
  }
  await recordBranchPush(deps, loop, ticket, branch, hasCommits)
  // `after` = the head sha of the branch after the push (https://docs.github.com/en/webhooks/webhook-events-and-payloads#push).
  // Written after the push, and only for a push with commits: the reconcile compares branches with this record, and a push that
  // carries no commits must stay visible to it. A sha that is not a real one (all zeros = deleted branch) is not recorded.
  if (hasCommits && realAfter !== null) await deps.store.recordBranchHead(ticket.id, branch, realAfter)
}

export const REAL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/** pull_request actions that can change what we know about a PR; others (labeled, assigned, review requests, ready_for_review, ...) carry no state we use. */
const PR_SIGNALS = ["opened", "reopened", "synchronize", "edited", "closed"]

/**
 * The webhook is only a signal: from the payload only the PR number is taken; the state (open / merged, head, base, head repository)
 * is read from GitHub (get a pull request) and the decision is made on it (applyPullState). A failed read is thrown: the claim is
 * released, GitHub redelivers, the reconcile also heals; nothing is written from the payload.
 */
async function handlePullRequestEvent(deps: TicketDeps, loop: Loop, action: string | null, pr: Obj): Promise<void> {
  if (!action || !PR_SIGNALS.includes(action)) return
  const number = int(pr.number)
  if (number === null) return
  const fresh = await deps.gh.getPull(loop.repo, number)
  if (!fresh) {
    console.info(`[tickets] pr #${number} ${action}: not found at GitHub, ignored`)
    return
  }
  // Tickets are re-read by the store inside the RPCs; `loop` is only used to find the ticket of this PR. A same-time conflict
  // (the database cannot order two snapshots of one second) re-reads the PR and repeats, twice at most, then the error goes up.
  await withFreshPull(deps, loop, fresh, (pr, current) => applyPullState(deps, current, pr, action === "opened" || action === "reopened"))
}

async function handleWorkflowRun(deps: TicketDeps, loop: Loop, action: string | null, run: Obj): Promise<void> {
  if (action !== "completed") return
  // Other workflows are not ours: silent. The origin of a grade run (event, repository) is checked once, by runIsTrusted.
  if (!isGradeWorkflowPath(str(run.path))) return
  // Push runs of grade.yml are a normal event, not an untrusted one: silent (the template restores tests from the base only on pull_request).
  if (str(run.event) !== GRADED_EVENT) return
  if (run.conclusion === "cancelled") return
  const id = int(run.id)
  const headSha = str(run.head_sha)
  const headRepoId = int(obj(run.head_repository).id)
  if (id === null || !headSha) return

  // `workflow_run.pull_requests` is not used: the PR of the run is proven by the report (processGradeRunEvent).
  // head_branch: https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (checked against the PR in grade.ts).
  await processGradeRunEvent(deps, loop, { id, attempt: int(run.run_attempt) ?? 1, headSha, headBranch: str(run.head_branch), path: str(run.path), event: str(run.event), headRepoId, url: str(run.html_url), completedAt: str(run.updated_at) })
}

/** `member` added (the invite was accepted): "You joined <repo>" once per user and repository. */
export async function recordJoined(deps: Pick<TicketDeps, "store">, run: { id: string; user_id: string }, repoFullName: string): Promise<void> {
  await deps.store.addActivity({
    user_id: run.user_id,
    sprint_run_id: run.id,
    ticket_run_id: null,
    kind: "joined",
    params: { repo: repoFullName },
    url: `https://github.com/${repoFullName}`,
    dedupe_key: `joined:${repoFullName.toLowerCase()}`,
  })
}
