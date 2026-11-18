import { deriveStatus } from "@/lib/grading/derive-status"
import { isoNow, type TicketDeps } from "./deps"
import { isRunCounted } from "./counted"
import { isOwnPull } from "./link"
import { prUrl, type Loop } from "./loop"
import { completeMerge } from "./merge"
import { MAX_REPORT_BYTES, readReportFromZip, type ParsedReport } from "./report"
import { WORKING_STATUSES, type ActivityKind, type CriterionResult, type TestsResult, type TicketRun, type UnpassedMerge } from "./types"

export const GRADE_WORKFLOW_PATH = ".github/workflows/grade.yml"
export const BLOCKED_PREFIXES = [".github/", "tests/"] as const
/** Dependency files in the root: changing them can change what the tests run against (docs/contracts/grade-report.md). */
export const BLOCKED_FILES = ["package.json", "package-lock.json"] as const

/** A finished grade run, from the `workflow_run` event or from the list of workflow runs (reconcile). */
export type GradeRun = { id: number; attempt: number; headSha: string; url: string | null; completedAt: string | null }

const isBlockedPath = (p: string) => BLOCKED_PREFIXES.some((prefix) => p.startsWith(prefix)) || (BLOCKED_FILES as readonly string[]).includes(p)

function summarize(report: ParsedReport | null): { passed: number; total: number; criteria: CriterionResult[] } {
  const criteria = report?.criteria ?? []
  const ran = criteria.filter((c) => c.status !== "skipped")
  return {
    passed: ran.filter((c) => c.status === "passed").length,
    total: ran.length,
    criteria: criteria.map(({ id, suite, kind, title, status, expected, got }) => ({ id, suite, kind, title, status, expected, got })),
  }
}

type Verdict = Pick<TestsResult, "status" | "error_kind" | "block_reason"> & { report: ParsedReport | null }

async function judge(deps: TicketDeps, loop: Loop, ticket: TicketRun, run: GradeRun, blocked: boolean): Promise<Verdict> {
  if (blocked) return { status: "error", error_kind: null, block_reason: "tests_or_ci_modified", report: null }
  const zip = await deps.gh.downloadGradeArtifact(loop.repo, run.id, MAX_REPORT_BYTES)
  const report = zip ? readReportFromZip(zip) : null
  // The report must describe exactly the run and the commit that were run.
  if (!report || report.head_sha !== run.headSha || report.run.id !== run.id || report.run.attempt !== run.attempt) {
    return { status: "error", error_kind: "no_report", block_reason: null, report: null }
  }
  // A report for another ticket (or none) does not grade this ticket, whatever it says (also its `error`):
  // the branch was not named <prefix>-NNN-….
  if (report.ticket !== ticket.code) return { status: "error", error_kind: "no_tests", block_reason: null, report: null }
  const derived = deriveStatus(report)
  if (derived.status === "error") return { status: "error", error_kind: derived.kind, block_reason: null, report }
  return { status: derived.status, error_kind: null, block_reason: null, report }
}


function toResult(deps: TicketDeps, ticket: TicketRun, run: GradeRun, verdict: Verdict, counts: ReturnType<typeof summarize>): TestsResult {
  return {
    version: 1,
    status: verdict.status,
    error_kind: verdict.error_kind,
    block_reason: verdict.block_reason,
    passed: counts.passed,
    total: counts.total,
    head_sha: run.headSha,
    ticket: ticket.code,
    run: { id: run.id, attempt: run.attempt, url: run.url, completed_at: run.completedAt ?? isoNow(deps) },
    criteria: counts.criteria,
  }
}

function activityFor(result: TestsResult): { kind: ActivityKind; params: Record<string, string | number> } {
  if (result.block_reason) return { kind: "tests_blocked", params: { ticket: result.ticket } }
  if (result.status === "error") {
    const kind = result.error_kind === "build_failed" ? "tests_build_failed" : "tests_no_report"
    return { kind, params: { ticket: result.ticket } }
  }
  return { kind: "tests_result", params: { ticket: result.ticket, passed: result.passed, total: result.total } }
}

/**
 * Counts one finished grade run for the ticket (docs/contracts/grade-report.md): stale commit, already counted run and
 * non-working tickets are ignored; PR files are checked first (a PR that changes .github/ or tests/ is not graded and
 * its artifact is not even downloaded); the artifact is validated; the status is derived by the platform.
 * A blocked run is marked as handled (last_run_id/attempt) so the reconcile does not process it again, but it is not an
 * attempt: `attempts` does not grow. The feed line "Tests not counted" is written once per run id + attempt.
 *
 * Known limitation: between `getPull` (the head check) and `listPullFilePaths` a new commit can be pushed, so the file list
 * may belong to a newer head than the run. Accepted: the newer head gets its own `synchronize` event and its own run, and a
 * result for a head that is no longer current is not shown (`ticket_runs.head_sha` differs). Documented in the contract.
 * GitHub errors (not 404/410) are thrown: the webhook releases the claim and GitHub can redeliver; reconcile logs them.
 */
export async function processGradeRun(deps: TicketDeps, loop: Loop, initial: TicketRun, run: GradeRun): Promise<"counted" | "ignored"> {
  let ticket = initial
  const prNumber = initial.pr_number
  if (!WORKING_STATUSES.includes(ticket.status) || prNumber === null) return "ignored"
  if (isRunCounted({ id: ticket.last_run_id, attempt: ticket.last_run_attempt }, run)) return "ignored"

  // GitHub is the source of truth for the head: the run counts only if it ran on the commit the open PR has now.
  // The files below are read at the current head, so a run of an older commit could hide a changed workflow.
  const pr = await deps.gh.getPull(loop.repo, prNumber)
  if (!pr || pr.state !== "open" || !isOwnPull(loop, pr) || pr.headSha !== run.headSha) {
    console.info(`[tickets] stale grade run ${run.id} for ${ticket.code}: not the current head of an open PR`)
    return "ignored"
  }
  if (ticket.head_sha !== run.headSha) {
    // The synchronize event has not arrived yet: bind the new head first, as synchronize would.
    if (!(await deps.store.linkPr(ticket.id, prNumber, run.headSha, "keep", pr.headRef))) return "ignored"
    ticket = { ...ticket, head_sha: run.headSha }
  }

  const files = await deps.gh.listPullFilePaths(loop.repo, prNumber)
  const blocked = files.truncated || files.paths.some(isBlockedPath)
  const verdict = await judge(deps, loop, ticket, run, blocked)
  const counts = summarize(verdict.report)

  const result = toResult(deps, ticket, run, verdict, counts)
  const nextStatus = result.status === "passed" && !result.block_reason ? "in_review" : "in_progress"
  const outcome = await deps.store.applyTestRun(ticket.id, { headSha: run.headSha, runId: run.id, attempt: run.attempt, result, nextStatus, countAttempt: !result.block_reason })
  if (outcome !== "applied") {
    console.info(`[tickets] grade run ${run.id}/${run.attempt} for ${ticket.code}: ${outcome}`)
    return "ignored"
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
  return "counted"
}

/**
 * A finished grade run for the head of a PR that was merged without passing tests (UnpassedMerge). Only a pass closes the
 * ticket; anything else is left as it is. Counted only if: the ticket is still in work; the run is exactly the remembered head;
 * GitHub says that PR is merged, from this repository, with that head (the "PR is open" rule of processGradeRun is replaced by
 * "PR is merged"); the files of that same PR are clean (no .github/, tests/, package.json, package-lock.json); the report is
 * valid for this run and ticket and its derived status is passed. Then the merged PR is bound again, the run is counted
 * (attempts + 1, feed line) and the ticket is closed by the usual merge handling (done, next ticket, day, "merged").
 */
export async function processMergedGradeRun(deps: TicketDeps, loop: Loop, merged: UnpassedMerge, run: GradeRun): Promise<"counted" | "ignored"> {
  const { store } = deps
  if (run.headSha !== merged.head_sha) return "ignored"
  const ticket = (await store.listTicketRuns(loop.run.id)).find((t) => t.id === merged.ticket_run_id)
  if (!ticket || !WORKING_STATUSES.includes(ticket.status)) return "ignored"
  // A new PR made the merged one history (the record is cleared): a late pass no longer closes the ticket.
  if (ticket.merged_head_sha !== merged.head_sha || ticket.merged_pr_number !== merged.pr) return "ignored"
  if (isRunCounted({ id: ticket.last_run_id, attempt: ticket.last_run_attempt }, run)) return "ignored"

  const pr = await deps.gh.getPull(loop.repo, merged.pr)
  if (!pr || !pr.merged || !isOwnPull(loop, pr) || pr.headSha !== run.headSha) {
    console.info(`[tickets] late grade run ${run.id} for ${ticket.code}: PR #${merged.pr} is not the merged PR of this head`)
    return "ignored"
  }
  const files = await deps.gh.listPullFilePaths(loop.repo, merged.pr)
  const blocked = files.truncated || files.paths.some(isBlockedPath)
  const verdict = await judge(deps, loop, ticket, run, blocked)
  if (verdict.status !== "passed" || verdict.block_reason) return "ignored"

  const previous = { pr: ticket.pr_number, head: ticket.head_sha, branch: ticket.pr_branch }
  if (!(await store.linkPr(ticket.id, merged.pr, run.headSha, "force", pr.headRef))) return "ignored"
  const result = toResult(deps, ticket, run, verdict, summarize(verdict.report))
  const outcome = await store.applyTestRun(ticket.id, { headSha: run.headSha, runId: run.id, attempt: run.attempt, result, nextStatus: "in_review" })
  if (outcome !== "applied") {
    // Not counted (an equal or newer run was counted meanwhile): the ticket does not keep the merged PR. A PR it had before
    // (a newer one, linked after the merge) is restored; otherwise the ticket is unlinked again.
    if (previous.pr !== null && previous.head !== null) await store.linkPr(ticket.id, previous.pr, previous.head, "force", previous.branch)
    else await store.unlinkPr(ticket.id, merged.pr)
    return "ignored"
  }
  await store.addActivity({
    user_id: loop.run.user_id,
    sprint_run_id: loop.run.id,
    ticket_run_id: ticket.id,
    kind: "tests_result",
    params: { ticket: ticket.code, passed: result.passed, total: result.total },
    url: run.url ?? prUrl(loop, merged.pr),
    dedupe_key: `tests:${run.id}:${run.attempt}`,
  })
  await completeMerge(deps, loop, { ...ticket, pr_number: merged.pr, head_sha: run.headSha }, pr.mergedAt)
  return "counted"
}
