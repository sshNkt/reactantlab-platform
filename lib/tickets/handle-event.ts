import { branchName, ticketCodeFromBranch } from "./branch"
import { GRADED_EVENT } from "./github"
import type { TicketDeps } from "./deps"
import { recordBranchPush } from "./push"
import { GRADE_WORKFLOW_PATH, processGradeRun, processMergedGradeRun } from "./grade"
import { byCode, loadLoop, type Loop } from "./loop"
import { withFreshPull } from "./observed"
import { applyPullState } from "./sync-pull"
import { int, obj, str, type Obj } from "./payload"
import { WORKING_STATUSES } from "./types"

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
  if (event === "pull_request") return handlePullRequestEvent(deps, loop, action, obj(payload.pull_request))
  return handleWorkflowRun(deps, loop, action, obj(payload.workflow_run))
}

/**
 * push: branch `<prefix>-NNN-…` of an unlocked ticket. First time -> step Branch (branch, branch_pushed_at) and the feed line;
 * a push with commits -> step Push (latest time); open -> in_progress. Deleted branches, other branches, locked/done tickets: ignored.
 */
async function handlePush(deps: TicketDeps, loop: Loop, payload: Obj): Promise<void> {
  const ref = str(payload.ref)
  if (!ref || payload.deleted === true) return
  const ticket = byCode(loop, ticketCodeFromBranch(ref, loop.run.ticket_prefix))
  if (!ticket || !(ticket.status === "open" || ticket.status === "in_progress" || ticket.status === "in_review")) return

  await recordBranchPush(deps, loop, ticket, branchName(ref), Array.isArray(payload.commits) && payload.commits.length > 0)
}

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
  // `path` may carry a ref suffix (".github/workflows/grade.yml@refs/heads/main"); only the file is compared.
  const path = str(run.path)?.split("@")[0]
  if (path !== GRADE_WORKFLOW_PATH) return
  if (run.conclusion === "cancelled") return
  // Push runs are not graded (the template restores tests from the base only on pull_request).
  if (str(run.event) !== GRADED_EVENT) {
    console.info(`[tickets] workflow_run ${int(run.id) ?? "?"}: event is not ${GRADED_EVENT}, ignored`)
    return
  }
  const id = int(run.id)
  const headSha = str(run.head_sha)
  if (id === null || !headSha) return

  // A PR merged without passing tests is remembered by its head: a passing run for exactly that head closes the ticket.
  const remembered = (await deps.store.listUnpassedMerges(loop.run.id)).find((m) => m.head_sha === headSha)
  if (remembered && int(obj(run.head_repository).id) === loop.run.repo_id) {
    await processMergedGradeRun(deps, loop, remembered, { id, attempt: int(run.run_attempt) ?? 1, headSha, url: str(run.html_url), completedAt: str(run.updated_at) })
    return
  }
  const prNumbers = Array.isArray(run.pull_requests) ? run.pull_requests.map((p) => int(obj(p).number)).filter((n): n is number => n !== null) : []
  // The run must come from a branch of the user's repository, not from a fork.
  if (int(obj(run.head_repository).id) !== loop.run.repo_id) {
    console.info(`[tickets] workflow_run ${id}: head repository is not this repository, ignored`)
    return
  }
  const ticket =
    loop.tickets.find((t) => t.pr_number !== null && prNumbers.includes(t.pr_number)) ?? byCode(loop, ticketCodeFromBranch(str(run.head_branch), loop.run.ticket_prefix))
  if (!ticket || !WORKING_STATUSES.includes(ticket.status)) {
    console.info(`[tickets] workflow_run ${id}: no working ticket for this run`)
    return
  }
  await processGradeRun(deps, loop, ticket, {
    id,
    attempt: int(run.run_attempt) ?? 1,
    headSha,
    url: str(run.html_url),
    completedAt: str(run.updated_at),
  })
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
