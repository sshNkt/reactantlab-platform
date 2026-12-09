import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { ensureMemorySafe } from "@/lib/memory/ensure"
import { deriveStatus } from "@/lib/grading/derive-status"
import { decideBlock, type BlockDecision } from "./blocks"
import { recordBlockSafe } from "./record-block"
import { DEFAULT_BRANCH, GRADED_EVENT } from "./github"
import { isoNow, type TicketDeps } from "./deps"
import { logError } from "./errors"
import { isRunCounted } from "./counted"
import { isOwnPull } from "./link"
import { MAX_REREADS } from "./observed"
import { prUrl, type Loop } from "./loop"
import { MAX_REPORT_BYTES, readReportFromZip, type ParsedReport } from "./report"
import type { GradeRunInfo, PullFiles, PullInfo } from "./github"
import { WORKING_STATUSES, type ActivityKind, type CriterionResult, type TestsResult, type TicketRun, type UnpassedMerge } from "./types"

export const GRADE_WORKFLOW_PATH = ".github/workflows/grade.yml"
export { BLOCKED_FILES, BLOCKED_PREFIXES } from "./blocks"

/** Log codes (one line, with the run id/attempt only) for a run that is not counted. */
export const GRADE_RUN_PR_MISMATCH = "grade_run_pr_mismatch"
export const GRADE_RUN_NO_TICKET = "grade_run_no_ticket"
/** The run is not what the platform grades: another workflow file or event, another repository, or the PR of the report does not match the run (see runIsTrusted, pullMatchesRun). */
export const GRADE_RUN_UNTRUSTED = "grade_run_untrusted"

/**
 * A finished grade run, from the `workflow_run` event or from the list of workflow runs (reconcile). Choosing a run by its commit only
 * selects a candidate: the link to a PR is proven by `pull_request` of its report (`workflow_run.pull_requests` is never used:
 * GitHub says it lists open PRs with the same head, not necessarily the PRs that started the run).
 * `report`: undefined = not downloaded yet (processGradeRun downloads it); null = no valid report.
 */
export type GradeRun = {
  id: number
  attempt: number
  headSha: string
  /** `workflow_run.head_branch` (https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run; the same field in List workflow runs). */
  headBranch: string | null
  /** `workflow_run.path`, possibly with a ref suffix (".github/workflows/grade.yml@refs/heads/main"). */
  path: string | null
  /** `workflow_run.event`. */
  event: string | null
  /** `workflow_run.head_repository.id`. */
  headRepoId: number | null
  url: string | null
  completedAt: string | null
  report?: ParsedReport | null
}

/** "counted" / "ignored"; "not_this_pr": the report of the run belongs to another PR or the run / its PR is not trusted (nothing is written, so a right run of the same commit still counts). */
export type GradeOutcome = "counted" | "ignored" | "not_this_pr"

const logRun = (code: string, run: GradeRun) => console.info(`[tickets] ${code} run ${run.id}/${run.attempt}`)

/** Finished, not cancelled runs of grade.yml (candidates, newest first); `headSha` narrows them to one commit. Origin is checked by runIsTrusted. */
export function finishedGradeRuns(runs: GradeRunInfo[], headSha?: string): GradeRunInfo[] {
  return runs.filter((r) => r.conclusion !== null && r.conclusion !== "cancelled" && (headSha === undefined || r.headSha === headSha))
}

const toGradeRun = (r: GradeRunInfo): GradeRun => ({
  id: r.id,
  attempt: r.attempt,
  headSha: r.headSha,
  headBranch: r.headBranch,
  path: r.path,
  event: r.event ?? null,
  headRepoId: r.headRepoId,
  url: r.url,
  completedAt: r.completedAt,
})

/**
 * RL-17: the incident code decides "is this run grade.yml" by its own rule (lib/incidents/path.ts: `@main` and `@feature/x` count, `grade.yml@x.yml` does not).
 * The two rules are different on purpose; this one belongs to the grading and is not changed for the incidents.
 * Exactly the grade workflow file; GitHub may append the ref ("<path>@refs/heads/main"), anything else after the path ("grade.yml@x.yml") is another file. */
export const isGradeWorkflowPath = (path: string | null | undefined): boolean =>
  typeof path === "string" && (path === GRADE_WORKFLOW_PATH || path.startsWith(`${GRADE_WORKFLOW_PATH}@refs/`))

/**
 * One check of the origin of a run for every path (webhook, reconcile, late pass): the run is of grade.yml (a `@refs/...` suffix of
 * `path` is allowed), started by `pull_request`, from the repository of this sprint run (not a fork).
 * https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (path, event, head_repository)
 * https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow (the same fields of a list item)
 */
export const runIsTrusted = (loop: Loop, run: GradeRun): boolean =>
  isGradeWorkflowPath(run.path) && run.event === GRADED_EVENT && run.headRepoId !== null && run.headRepoId === loop.run.repo_id

/**
 * The PR named by the report (read from GitHub, https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) is the PR that started the run:
 * open (or merged and closed, for a late pass); head.sha = run.head_sha; head.ref = run.head_branch; base.ref = main;
 * head.repo.id = base.repo.id = the repository of the sprint run.
 */
export const pullMatchesRun = (loop: Loop, pr: PullInfo | null, run: GradeRun, merged: boolean): pr is PullInfo =>
  pr !== null &&
  (merged ? pr.merged && pr.state === "closed" : pr.state === "open") &&
  pr.headSha === run.headSha &&
  run.headBranch !== null &&
  pr.headRef === run.headBranch &&
  pr.baseRef === DEFAULT_BRANCH &&
  isOwnPull(loop, pr)

/** The report of the run (downloaded and validated); null if there is none, it is invalid, or it is not the report of this run and commit. */
async function loadRunReport(deps: TicketDeps, loop: Loop, run: GradeRun): Promise<ParsedReport | null> {
  if (run.report !== undefined) return run.report
  const zip = await deps.gh.downloadGradeArtifact(loop.repo, run.id, MAX_REPORT_BYTES)
  const report = zip ? readReportFromZip(zip) : null
  // The report must describe exactly the run and the commit that were run.
  if (!report || report.head_sha !== run.headSha || report.run.id !== run.id || report.run.attempt !== run.attempt) return null
  return report
}

/** The only ticket in work whose PR head is this commit: without a report it is the only place a `no_report` may be written. */
const soleTicketAtHead = (tickets: TicketRun[], headSha: string): TicketRun | null => {
  const at = tickets.filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number !== null && t.head_sha === headSha)
  return at.length === 1 ? at[0] : null
}

/** The report says the run was started by PR `prNumber` into main, for the commit of the run. */
const reportIsForPr = (report: ParsedReport, prNumber: number, headSha: string) =>
  report.pull_request.number === prNumber && report.pull_request.base_ref === DEFAULT_BRANCH && report.pull_request.head_sha === headSha && report.head_sha === headSha

/** Log code: some files of the PR could not be read by content (too large or binary). One line, no paths, no content. */
export const SECRET_SCAN_SKIPPED = "secret_scan_skipped"

/** The block of a PR from its files (RL-30). Same for the webhook, the reconcile and the late pass. Logs only the count of skipped files. */
function blockOf(ticket: TicketRun, listing: PullFiles, run: GradeRun): BlockDecision | null {
  const { block, scanSkipped } = decideBlock(listing, ticket.scope_paths, ticket.outside_limit)
  if (scanSkipped > 0) console.info(`[tickets] ${SECRET_SCAN_SKIPPED} run ${run.id}/${run.attempt}`)
  return block
}

/**
 * `passed`/`total` count only the criteria of the ticket's own suite (`suite === ticketCode`): the report of a run also holds
 * scaffold and earlier tickets (the tests of every ticket up to the current one run). `criteria` keeps all of them, and the status
 * is derived (deriveStatus) from all of them as before.
 */
function summarize(report: ParsedReport | null, ticketCode: string): { passed: number; total: number; criteria: CriterionResult[] } {
  const criteria = report?.criteria ?? []
  const ran = criteria.filter((c) => c.suite === ticketCode && c.status !== "skipped")
  return {
    passed: ran.filter((c) => c.status === "passed").length,
    total: ran.length,
    criteria: criteria.map(({ id, suite, kind, title, status, expected, got }) => ({ id, suite, kind, title, status, expected, got })),
  }
}

type Verdict = Pick<TestsResult, "status" | "error_kind" | "block_reason" | "block_detail"> & { report: ParsedReport | null }

function judge(ticket: TicketRun, run: GradeRun, report: ParsedReport | null, block: BlockDecision | null): Verdict {
  // A block is more important than red tests; the report is not used.
  if (block) return { status: "error", error_kind: null, block_reason: block.reason, ...(block.detail ? { block_detail: block.detail } : {}), report: null }
  if (!report) return { status: "error", error_kind: "no_report", block_reason: null, report: null }
  // A report for another ticket (or none) does not grade this ticket, whatever it says (also its `error`):
  // the branch was not named <prefix>-NNN-….
  if (report.ticket !== ticket.code) return { status: "error", error_kind: "no_tests", block_reason: null, report: null }
  const derived = deriveStatus(report)
  if (derived.status === "error") return { status: "error", error_kind: derived.kind, block_reason: null, report }
  return { status: derived.status, error_kind: null, block_reason: null, report }
}

function toResult(deps: TicketDeps, ticket: TicketRun, pr: number, run: GradeRun, verdict: Verdict, counts: ReturnType<typeof summarize>): TestsResult {
  return {
    version: 1,
    status: verdict.status,
    error_kind: verdict.error_kind,
    block_reason: verdict.block_reason,
    ...(verdict.block_detail ? { block_detail: verdict.block_detail } : {}),
    passed: counts.passed,
    total: counts.total,
    head_sha: run.headSha,
    pr_number: pr,
    ticket: ticket.code,
    run: { id: run.id, attempt: run.attempt, url: run.url, completed_at: run.completedAt ?? isoNow(deps) },
    criteria: counts.criteria,
  }
}

function activityFor(result: TestsResult): { kind: ActivityKind; params: Record<string, string | number> } {
  if (result.block_reason) return { kind: "tests_blocked", params: { ticket: result.ticket, reason: result.block_reason } }
  if (result.status === "error") {
    const kind = result.error_kind === "build_failed" ? "tests_build_failed" : "tests_no_report"
    return { kind, params: { ticket: result.ticket } }
  }
  return { kind: "tests_result", params: { ticket: result.ticket, passed: result.passed, total: result.total, status: result.status } }
}

/**
 * Counts one finished grade run for the ticket (docs/contracts/grade-report.md): stale commit, already counted run and
 * non-working tickets are ignored; the report is downloaded first, because it proves which PR the run belongs to; then the PR is
 * read from GitHub (the head must be the current one) and its files are checked (a PR that changes .github/ or tests/ is not
 * graded: the report is not used); the report is validated; the status is derived by the platform.
 * A blocked run is marked as handled (last_run_id/attempt) so the reconcile does not process it again, but it is not an
 * attempt: `attempts` does not grow. The feed line "Tests not counted" is written once per run id + attempt.
 *
 * Known limitation: between `getPull` (the head check) and `listPullFilePaths` a new commit can be pushed, so the file list
 * may belong to a newer head than the run. Accepted: the newer head gets its own `synchronize` event and its own run, and a
 * result for a head that is no longer current is not shown (`ticket_runs.head_sha` differs). Documented in the contract.
 * GitHub errors (not 404/410) are thrown: the webhook releases the claim and GitHub can redeliver; reconcile logs them.
 */
export async function processGradeRun(deps: TicketDeps, loop: Loop, initial: TicketRun, run: GradeRun): Promise<GradeOutcome> {
  let ticket = initial
  const prNumber = initial.pr_number
  if (!WORKING_STATUSES.includes(ticket.status) || prNumber === null) return "ignored"
  if (isRunCounted({ id: ticket.last_run_id, attempt: ticket.last_run_attempt }, run)) return "ignored"
  if (!runIsTrusted(loop, run)) {
    logRun(GRADE_RUN_UNTRUSTED, run)
    return "not_this_pr"
  }

  // The link to the PR is proven by the report. No valid report: the run is a candidate by its commit only and is counted as `no_report`.
  const report = await loadRunReport(deps, loop, run)
  if (report && !reportIsForPr(report, prNumber, run.headSha)) {
    logRun(GRADE_RUN_PR_MISMATCH, run)
    return "not_this_pr"
  }
  // A run without a report has its own position (`no_report_run_*`); it never competes with the confirmed one above, and a valid run
  // with a smaller id than a no_report run is still counted.
  if (!report && isRunCounted({ id: ticket.no_report_run_id, attempt: ticket.no_report_run_attempt }, run)) return "ignored"

  // A run without a report must not roll back a valid result of the same PR and head (a broken run of another PR with the same
  // commit). The database decides that under the lock (ticket_apply_run); this check only saves the GitHub calls (getPull, the file
  // list): a repeated reconcile pass must not cost API calls for it.
  // Exception: a stored BLOCKED result. A blocked verdict does not depend on the report, and a new run (another attempt) of a blocked
  // PR must still be marked as handled (last_run_*) so that the reconcile does not return to it; that needs the file list.
  const had = ticket.tests_result
  if (!report && had && !had.block_reason && had.pr_number === prNumber && had.head_sha === run.headSha && had.error_kind !== "no_report") return "ignored"

  // GitHub is the source of truth for the head: the run counts only if it ran on the commit the open PR has now.
  // The files below are read at the current head, so a run of an older commit could hide a changed workflow.
  const pr = await deps.gh.getPull(loop.repo, prNumber)
  // The run must be for a PR into main (a PR into another branch is never graded) from this repository.
  if (!pr || pr.state !== "open" || !isOwnPull(loop, pr) || pr.baseRef !== DEFAULT_BRANCH || pr.headSha !== run.headSha) {
    console.info(`[tickets] stale grade run ${run.id} for ${ticket.code}: not the current head of an open PR into ${DEFAULT_BRANCH}`)
    return "ignored"
  }
  // The PR must be the one that started the run: its branch is the head_branch of the run (with or without a report).
  if (run.headBranch === null || pr.headRef !== run.headBranch) {
    logRun(GRADE_RUN_UNTRUSTED, run)
    return "not_this_pr"
  }
  if (ticket.head_sha !== run.headSha) {
    // The synchronize event has not arrived yet: bind the new head first, as synchronize would.
    const bind = (p: typeof pr, expectedRevision?: number) =>
      deps.store.linkPr(ticket.id, { pr: prNumber, headSha: run.headSha, base: p.baseRef, prBranch: p.headRef, observedAt: p.updatedAt, expectedRevision, mode: "keep" })
    let linked = await bind(pr)
    for (let reread = 0; linked.reason === "same_time_conflict" && linked.revision !== null && reread < MAX_REREADS; reread++) {
      // The same second, another state: read the PR again and judge by the fresh state; the write is allowed only if the row is still
      // at the revision the conflict reported (database p_expected_revision), otherwise it conflicts again and the PR is read again.
      const again = await deps.gh.getPull(loop.repo, prNumber)
      if (!pullMatchesRun(loop, again, run, false)) return "ignored"
      linked = await bind(again, linked.revision)
    }
    if (!linked.linked) return "ignored"
    ticket = { ...ticket, head_sha: run.headSha }
  }

  const listing = await deps.gh.listPullFilePaths(loop.repo, prNumber)
  const block = blockOf(ticket, listing, run)
  // Only a stored blocked result got here (the check above): if the PR is not blocked now, a run without a report still must not replace it.
  if (!report && !block && had && had.pr_number === prNumber && had.head_sha === run.headSha && had.error_kind !== "no_report") return "ignored"
  const verdict = judge(ticket, run, report, block)
  const counts = summarize(verdict.report, ticket.code)

  const result = toResult(deps, ticket, prNumber, run, verdict, counts)
  const nextStatus = result.status === "passed" && !result.block_reason ? "in_review" : "in_progress"
  const outcome = await deps.store.applyTestRun(ticket.id, { pr: prNumber, headSha: run.headSha, runId: run.id, attempt: run.attempt, result, nextStatus, countAttempt: !result.block_reason })
  if (outcome !== "applied") {
    console.info(`[tickets] grade run ${run.id}/${run.attempt} for ${ticket.code}: ${outcome}`)
    return "ignored"
  }

  // RL-09: the review record of this run. Never fails the grade (the hook logs its own errors; the reconcile repairs a missing record).
  try {
    await deps.reviews?.onGradeCounted({ ticket, userId: loop.run.user_id, result })
  } catch (error) {
    if (!(await logUnlessUserGone(error, loop.run.user_id, "review"))) logError("review hook failed", error)
  }
  // RL-30: the fact of the block is kept apart from the review record (a new grade run overwrites that one). RL-11: a blocked run is a note
  // of Ana, recomputed from these facts. Neither throws.
  if (result.block_reason) {
    await recordBlockSafe(deps.store, ticket, loop.run.user_id, result)
    await ensureMemorySafe(deps.memory, { userId: loop.run.user_id, sprintRunId: loop.run.id })
  }

  const { kind, params } = activityFor(result)
  await deps.store.addActivity({
    user_id: loop.run.user_id,
    sprint_run_id: loop.run.id,
    ticket_run_id: ticket.id,
    kind,
    params,
    url: run.url ?? prUrl(loop, prNumber),
    dedupe_key: `tests:${run.id}:${run.attempt}`,
  })
  // RL-10: a counted red run (tests failed, not a block or an error) may be the second in a row. Never fails the grade.
  if (result.status === "failed" && !result.block_reason && deps.onRedRun) {
    try {
      await deps.onRedRun(ticket.id, loop.run.user_id)
    } catch (error) {
      if (!(await logUnlessUserGone(error, loop.run.user_id, "chat"))) logError("red run hook failed", error)
    }
  }
  return "counted"
}

/**
 * A finished grade run for the head of a PR that was merged without passing tests (UnpassedMerge). Only a pass closes the
 * ticket; anything else is left as it is. Counted only if: the ticket is still in work; the run is exactly the remembered head;
 * GitHub says that PR is merged, from this repository, with that head (the "PR is open" rule of processGradeRun is replaced by
 * "PR is merged"); the files of that same PR are clean (no secret, no .github/, tests/, package.json, package-lock.json, not too many files outside the ticket); the report is
 * valid for this run and ticket and its derived status is passed. Then one database call (`ticket_apply_merged_run`) counts the run
 * (attempts + 1, feed line) and closes the ticket (done, next ticket, day, "merged") in a single transaction.
 */
export async function processMergedGradeRun(deps: TicketDeps, loop: Loop, merged: UnpassedMerge, run: GradeRun): Promise<GradeOutcome> {
  const { store } = deps
  if (run.headSha !== merged.head_sha) return "ignored"
  const ticket = (await store.listTicketRuns(loop.run.id)).find((t) => t.id === merged.ticket_run_id)
  if (!ticket || !WORKING_STATUSES.includes(ticket.status)) return "ignored"
  // A new PR made the merged one history (the record is cleared): a late pass no longer closes the ticket.
  if (ticket.merged_head_sha !== merged.head_sha || ticket.merged_pr_number !== merged.pr) return "ignored"
  if (isRunCounted({ id: ticket.last_run_id, attempt: ticket.last_run_attempt }, run)) return "ignored"
  if (!runIsTrusted(loop, run)) {
    logRun(GRADE_RUN_UNTRUSTED, run)
    return "not_this_pr"
  }

  // Only a pass proves anything here: the report must be valid and say that this run was started by the merged PR into main.
  const report = await loadRunReport(deps, loop, run)
  if (!report) return "ignored"
  if (!reportIsForPr(report, merged.pr, merged.head_sha)) {
    logRun(GRADE_RUN_PR_MISMATCH, run)
    return "not_this_pr"
  }

  const pr = await deps.gh.getPull(loop.repo, merged.pr)
  if (!pr || !pr.merged || pr.state !== "closed" || !isOwnPull(loop, pr) || pr.baseRef !== DEFAULT_BRANCH || pr.headSha !== run.headSha) {
    console.info(`[tickets] late grade run ${run.id} for ${ticket.code}: PR #${merged.pr} is not the merged PR of this head into ${DEFAULT_BRANCH}`)
    return "ignored"
  }
  if (run.headBranch === null || pr.headRef !== run.headBranch) {
    logRun(GRADE_RUN_UNTRUSTED, run)
    return "not_this_pr"
  }
  const listing = await deps.gh.listPullFilePaths(loop.repo, merged.pr)
  const verdict = judge(ticket, run, report, blockOf(ticket, listing, run))
  if (verdict.status !== "passed" || verdict.block_reason) return "ignored"

  const result = toResult(deps, ticket, merged.pr, run, verdict, summarize(verdict.report, ticket.code))
  // One transaction in the database: the conditions (still this merged PR and head remembered, no new PR linked, the run is newer)
  // are checked at the moment of the write; the result is counted, the ticket is closed and the sprint settled together.
  const outcome = await store.applyMergedRun(ticket.id, {
    pr: merged.pr,
    headSha: run.headSha,
    prBranch: pr.headRef,
    runId: run.id,
    attempt: run.attempt,
    result,
    mergedAt: pr.mergedAt ?? isoNow(deps),
    repoUrl: loop.repoUrl,
    testsUrl: run.url ?? prUrl(loop, merged.pr),
  })
  if (outcome !== "done") {
    console.info(`[tickets] late grade run ${run.id}/${run.attempt} for ${ticket.code}: ${outcome}`)
    return "ignored"
  }
  // RL-11: the late pass closed the ticket (the second way a ticket is closed): the memory is recomputed. Never throws.
  await ensureMemorySafe(deps.memory, { userId: loop.run.user_id, sprintRunId: loop.run.id })
  return "counted"
}

/**
 * workflow_run: the ticket is found by the PR number of the report, never by the branch or the commit.
 * Candidates are tickets in work with a linked PR and PRs merged without passing (for the commit of the run); none -> grade_run_no_ticket.
 * No valid report (nothing says which PR): counted as `no_report` only for the one ticket whose PR head is this commit.
 * A report of a PR that is not linked to any ticket -> grade_run_pr_mismatch. Nothing is written for a run that is not counted.
 */
export async function processGradeRunEvent(deps: TicketDeps, loop: Loop, run: GradeRun): Promise<void> {
  if (!runIsTrusted(loop, run)) return logRun(GRADE_RUN_UNTRUSTED, run)
  const linked = loop.tickets.filter((t) => WORKING_STATUSES.includes(t.status) && t.pr_number !== null)
  const merges = (await deps.store.listUnpassedMerges(loop.run.id)).filter((m) => m.head_sha === run.headSha)
  if (linked.length === 0 && merges.length === 0) return logRun(GRADE_RUN_NO_TICKET, run)

  const report = await loadRunReport(deps, loop, run)
  const loaded = { ...run, report }
  if (!report) {
    const sole = soleTicketAtHead(linked, run.headSha)
    if (!sole) return logRun(GRADE_RUN_NO_TICKET, run)
    await processGradeRun(deps, loop, sole, loaded)
    return
  }
  const number = report.pull_request.number
  const ticket = linked.find((t) => t.pr_number === number)
  if (ticket) {
    await processGradeRun(deps, loop, ticket, loaded)
    return
  }
  const merged = merges.find((m) => m.pr === number)
  if (merged) {
    await processMergedGradeRun(deps, loop, merged, loaded)
    return
  }
  logRun(GRADE_RUN_PR_MISMATCH, run)
}

/**
 * Reconcile: the candidate runs of one commit (newest first) are looked through for a valid report of this PR. A run whose report
 * belongs to another PR is skipped (logged, not counted, not marked); a run without a valid report is skipped too, so neither
 * hides the right older run. The first run with a report of this PR is processed and ends the search. Only if there is none, and
 * the ticket is the only one in work with this head, the newest run without a report is counted as `no_report` (not for a late pass).
 * Runs already counted are skipped without a download.
 */
export async function reconcileRunsFor(deps: TicketDeps, loop: Loop, ticket: TicketRun, runs: GradeRunInfo[], headSha: string, merged?: UnpassedMerge): Promise<void> {
  let blank: GradeRun | null = null
  for (const candidate of finishedGradeRuns(runs, headSha)) {
    const run = toGradeRun(candidate)
    if (!runIsTrusted(loop, run)) {
      logRun(GRADE_RUN_UNTRUSTED, run)
      continue
    }
    if (isRunCounted({ id: ticket.last_run_id, attempt: ticket.last_run_attempt }, run)) continue
    const report = await loadRunReport(deps, loop, run)
    if (!report) {
      // Counted already as a no_report (its own position): not a candidate again; older ones are counted too (lower id).
      if (!isRunCounted({ id: ticket.no_report_run_id, attempt: ticket.no_report_run_attempt }, run)) blank ??= run
      continue
    }
    const loaded = { ...run, report }
    const outcome = merged ? await processMergedGradeRun(deps, loop, merged, loaded) : await processGradeRun(deps, loop, ticket, loaded)
    if (outcome !== "not_this_pr") return
  }
  if (!blank || merged) return
  const sole = soleTicketAtHead(await deps.store.listTicketRuns(loop.run.id), headSha)
  if (sole?.id === ticket.id) await processGradeRun(deps, loop, ticket, { ...blank, report: null })
}
