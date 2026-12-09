import { REAL_SHA } from "@/lib/github/sha"
import { GRADED_EVENT } from "./github"
import { branchName, ticketCodeOfBranch } from "./branch"
import { nowOf, type TicketDeps } from "./deps"
import { recordBranchPush } from "./push"
import { SAFE_BRANCH } from "./reconcile"
import { isGradeWorkflowPath, processGradeRunEvent } from "./grade"
import { byCode, loadLoop, type Loop } from "./loop"
import { GithubRateLimitError } from "./errors"
import { isOurApp } from "./kai-author"
import { ensureKaiPulls } from "./kai-pr"
import { withFreshPull } from "./observed"
import { applyPullState } from "./sync-pull"
import { ensureStandupsSafe } from "./standups"
import { int, obj, str, type Obj } from "./payload"
import { handleWorkflowIncident } from "@/lib/incidents/incident"

/**
 * Entry point for the repository events of a user's sprint repository: push, pull_request, workflow_run.
 * Only the run found by `repository.id` is touched; an unknown or finished repository is logged and ignored.
 * Payloads and secrets are never logged: only event names, PR numbers and ticket codes.
 */
export async function handleTicketEvent(deps: TicketDeps, event: string, action: string | null, payload: Obj): Promise<void> {
  if (event !== "push" && event !== "pull_request" && event !== "workflow_run") return
  // RL-17: a workflow other than grade.yml is recorded and the owner is told, BEFORE the pause and before the active-run lookup: it needs no GitHub
  // and the repository may belong to a finished run. A grade.yml run never throws out of it; the record of another workflow throws when it could not be
  // written (the claim of the delivery is then freed, see handleWorkflowIncident). It does not change what follows.
  if (event === "workflow_run" && deps.incidents) await handleWorkflowIncident(deps.incidents, action, payload)
  // RL-25: during the pause after the GitHub rate limit the event is not handled and GitHub is not asked: the delivery counts as handled
  // (the webhook is only a signal, nothing is written from the payload) and the reconcile after the pause catches the state up.
  if (await deps.pause?.isPaused()) {
    console.info(`[tickets] ${event}: GitHub paused after the rate limit, left to the reconcile`)
    return
  }
  try {
    await processTicketEvent(deps, event, action, payload)
  } catch (error) {
    // A limit that is hit here is saved as a pause (the delivery fails as before and may be redelivered).
    if (error instanceof GithubRateLimitError) await deps.pause?.remember(error)
    throw error
  }
}

async function processTicketEvent(base: TicketDeps, event: string, action: string | null, payload: Obj): Promise<void> {
  const repository = obj(payload.repository)
  const repoId = int(repository.id)
  if (repoId === null) return
  const run = await base.store.findActiveSprintRun(repoId)
  if (!run) {
    console.info(`[tickets] ${event}: no active sprint run for this repository`)
    return
  }
  // RL-17: access to this repository was taken away and it is archived. The event is still counted (grade, blocks, XP: the rules are not touched), but nothing
  // that asks GitHub to write or an AI to answer is started: no review record (so no Ana, no AI call), no Kai PR.
  const revoked = Boolean(run.access_revoked_at)
  if (revoked) console.info(`[tickets] ${event}: access revoked for this repository, no review and no write to GitHub`)
  const deps: TicketDeps = revoked ? { ...base, reviews: undefined, kai: undefined } : base
  const loop = await loadLoop(deps, run, str(repository.full_name))
  if (!loop) return

  if (event === "push") return handlePush(deps, loop, payload)
  if (event === "pull_request") await handlePullRequestEvent(deps, loop, action, obj(payload.pull_request))
  else await handleWorkflowRun(deps, loop, action, obj(payload.workflow_run))
  // A merge (or a late green run) may have opened a code_review ticket: Kai opens his PR there (idempotent, a no-op without one to open).
  if (!revoked) await ensureKaiPulls(deps, loop)
  // A merge opened the next ticket: its standup (idempotent). A failure must not fail the event.
  await ensureStandupsSafe(deps, loop.run.id)
}

/**
 * push: branch `<prefix>-NNN-…` of an unlocked ticket. First time -> step Branch (branch, branch_pushed_at) and the feed line;
 * a push with commits -> step Push (latest time); open -> in_progress. Other branches, locked/done tickets: ignored.
 *
 * RL-25: the event is only a SIGNAL for the branch head. The head that is recorded (`ticket_runs.branch_obs`) is what GitHub says now
 * (get a branch, https://docs.github.com/en/rest/branches/branches#get-a-branch; Contents: read), observed at the time taken BEFORE that
 * read; the database writes it only if the observation is newer than the recorded one (a late event cannot roll a head back).
 *   - `deleted: true`: a tombstone ONLY if get a branch confirms the branch is absent (404). If the branch exists (created anew, or a student's
 *     push that this event is late for), NOTHING is written (neither a tombstone nor the current sha): a head recorded here would hide that
 *     push from the reconcile, which finds the change and counts it.
 *   - a push by OUR App (Kai): the head is written only if GitHub's head equals `after` of the payload; any other head is someone else's
 *     later push, left to the reconcile.
 *   - a 404 of get a branch WITHOUT `deleted`: nothing is recorded (no tombstone from a read that may be wrong), and the push is counted
 *     WITHOUT a freshness check, on purpose (the event says a push happened; the reconcile heals the head).
 *   - an error of get a branch other than 404 is thrown: the webhook answers 5xx on purpose, the delivery is redelivered and the reconcile heals.
 *   - a late event (an equal or newer observation of the branch is recorded already) is not counted as a push: the observation that
 *     came first has recorded the push already.
 * The clocks of two instances may differ by a little; accepted (the database refuses a time more than 5 minutes ahead of its own).
 */
async function handlePush(deps: TicketDeps, loop: Loop, payload: Obj): Promise<void> {
  const ref = str(payload.ref)
  if (!ref) return
  const ticket = byCode(loop, ticketCodeOfBranch(loop.tickets, ref, loop.run.ticket_prefix))
  if (!ticket || !(ticket.status === "open" || ticket.status === "in_progress" || ticket.status === "in_review")) return

  const branch = branchName(ref)
  const hasCommits = Array.isArray(payload.commits) && payload.commits.length > 0
  const after = str(payload.after)
  const realAfter = after !== null && REAL_SHA.test(after) && !/^0+$/.test(after) ? after : null
  const isKai = ticket.type === "code_review"
  // Safeguard independent of who the sender is: the head that is recorded for the branch already (Kai's commit, written before the
  // branch was created) is not a new push. The reconcile skips an unchanged head the same way (reconcileBranches).
  if (payload.deleted !== true && isKai && realAfter !== null && ticket.branch_heads[branch] === realAfter) return

  const observedAt = nowOf(deps)
  const head = SAFE_BRANCH.test(branch) ? await deps.gh.getBranchSha(loop.repo, branch) : null
  if (payload.deleted === true) {
    // The branch is gone (confirmed by a 404): a tombstone, so that a late push of the old branch is not taken back and the same branch
    // created again at the same commit is a push. If it exists (head !== null) or the name cannot be asked, nothing is written.
    if (head === null && SAFE_BRANCH.test(branch)) await deps.store.recordBranchHead(ticket.id, branch, null, observedAt)
    return
  }
  // A push by OUR App (Kai creating his branch) is not the student's Push: no steps, no feed line. Only the head is remembered,
  // so that the reconcile does not find that commit as "changed" and count it. The sender is compared with the bot user of our App
  // (`sender.id`, `sender.login`; another bot's push counts as a push): https://docs.github.com/en/webhooks/webhook-events-and-payloads#push (common property `sender`).
  const sender = obj(payload.sender)
  if (isKai && (await isOurApp(deps, { id: int(sender.id), login: str(sender.login) }))) {
    if (head !== null && head === realAfter) await deps.store.recordBranchHead(ticket.id, branch, head, observedAt)
    return
  }
  // The freshness is checked WITHOUT a write, then the push (repeatable: feed line by dedupe_key, push time only moves forward), then the head.
  if (head !== null && (await deps.store.isBranchObservationStale(ticket.id, branch, observedAt))) {
    console.info(`[tickets] push ${ticket.code}: a newer observation of the branch is recorded, ignored`)
    return
  }
  await recordBranchPush(deps, loop, ticket, branch, hasCommits)
  // Written after the push, and only for a push with commits: the reconcile compares branches with this record, and a push that
  // carries no commits must stay visible to it.
  if (hasCommits && head !== null) await deps.store.recordBranchHead(ticket.id, branch, head, observedAt)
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
