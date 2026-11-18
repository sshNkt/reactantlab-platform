import { branchName, ticketCodeFromBranch } from "./branch"
import { GRADED_EVENT } from "./github"
import type { TicketDeps } from "./deps"
import { recordBranchPush } from "./push"
import { GRADE_WORKFLOW_PATH, processGradeRun, processMergedGradeRun } from "./grade"
import { isOwnPull, linkPullRequest, unlinkAndRebind, type PullRef } from "./link"
import { byCode, loadLoop, type Loop } from "./loop"
import { handleMergedPull } from "./merge"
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

function toPullRef(pr: Obj): PullRef | null {
  const head = obj(pr.head)
  const number = int(pr.number)
  const headSha = str(head.sha)
  const baseRef = str(obj(pr.base).ref)
  if (number === null || !headSha || !baseRef) return null
  return { number, title: typeof pr.title === "string" ? pr.title : "", headRef: str(head.ref) ?? "", headSha, baseRef, headRepoId: int(obj(head.repo).id) }
}

async function handlePullRequestEvent(deps: TicketDeps, loop: Loop, action: string | null, pr: Obj): Promise<void> {
  const ref = toPullRef(pr)
  if (!ref) return
  if (action === "opened" || action === "reopened" || action === "synchronize") {
    await linkPullRequest(deps, loop, ref, action !== "synchronize")
    return
  }
  if (action !== "closed") return

  if (!isOwnPull(loop, ref)) {
    console.info(`[tickets] pr #${ref.number} closed: head is not in this repository, ignored`)
    return
  }
  // Only the PR that is linked to a ticket can close it (a merged PR that was never linked waits for the reconcile of open PRs).
  const ticket = loop.tickets.find((t) => t.pr_number === ref.number)
  if (!ticket) {
    console.info(`[tickets] pr #${ref.number} closed: not linked to a ticket`)
    return
  }
  if (pr.merged === true) {
    const stamp = str(pr.merged_at)
    const mergedAt = stamp && Number.isFinite(Date.parse(stamp)) ? new Date(stamp).toISOString() : null
    await handleMergedPull(deps, loop, ticket, { number: ref.number, headSha: ref.headSha, mergedAt })
    return
  }
  // Closed without merge: the ticket goes back to work; another open PR of the ticket, if any, is linked. No feed text for this event.
  if (await unlinkAndRebind(deps, loop, ticket, ref.number)) console.info(`[tickets] pr #${ref.number} closed without merge: ${ticket.code} back in progress`)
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
