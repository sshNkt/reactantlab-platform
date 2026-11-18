import type {
  ApplyTestRunInput,
  ApplyTestRunOutcome,
  NewActivity,
  SprintRunCtx,
  SprintTicket,
  TicketRun,
  LinkMode,
  UnpassedMerge,
} from "./types"

/**
 * Persistence of the ticket loop. Every method that changes a row is one atomic, conditional statement
 * (`update ... where <precondition> returning`): the boolean result says whether this call made the change,
 * so a repeated or concurrent event does nothing the second time. Implementation: ./supabase-store.ts.
 */
export type TicketStore = {
  /** Active (not completed) run on this GitHub repository; with two sprints in one repo, the lower sprint position. */
  findActiveSprintRun(repoId: number): Promise<SprintRunCtx | null>
  findActiveSprintRunForUser(userId: string): Promise<SprintRunCtx | null>
  getSprintRun(id: string): Promise<SprintRunCtx | null>
  listSprintTickets(sprintId: string): Promise<SprintTicket[]>
  /** Ordered by ticket position. */
  listTicketRuns(sprintRunId: string): Promise<TicketRun[]>
  /** Insert, ignoring rows that exist already (unique sprint_run_id + ticket_id). */
  insertTicketRuns(rows: { user_id: string; sprint_run_id: string; ticket_id: string; status: "open" | "locked"; started_at: string | null }[]): Promise<void>

  /** Sets branch + branch_pushed_at only if no branch was recorded yet. True = first time. */
  recordBranch(ticketRunId: string, branch: string, at: string): Promise<boolean>
  /** The branch of the ticket becomes `branch` (the last branch a push with commits came to). */
  setBranch(ticketRunId: string, branch: string): Promise<void>
  /** Last push with commits wins (older timestamps do not overwrite newer ones). */
  recordPush(ticketRunId: string, at: string): Promise<void>
  /** open -> in_progress. */
  markInProgress(ticketRunId: string): Promise<void>
  /** Binds the PR and its head. Only while the ticket is working and has no other PR, unless `mode` allows replacing: "newer" = only an older PR (lower number) is replaced, checked in the same statement; "force" = any PR (late close by a merged PR). False = not linked. */
  linkPr(ticketRunId: string, pr: number, headSha: string, mode?: LinkMode, prBranch?: string | null): Promise<boolean>
  /** in_review -> in_progress (a new commit made the last report outdated). */
  demoteFromReview(ticketRunId: string): Promise<void>
  /** PR closed without merge: pr_number and head_sha cleared, status in_progress. Only if the ticket still has this PR and is not done. */
  unlinkPr(ticketRunId: string, pr: number): Promise<boolean>
  /**
   * Counts one grade run: tests_result, attempts + 1, last_run_*, status. Atomic with the checks: head_sha equals
   * `headSha`, the status is working, and (runId, attempt) is newer than the last counted run.
   */
  applyTestRun(ticketRunId: string, input: ApplyTestRunInput): Promise<ApplyTestRunOutcome>

  /** status <> done -> done, merged_at; the remembered merged PR is cleared. True = this call closed the ticket. */
  markDone(ticketRunId: string, mergedAt: string): Promise<boolean>
  /** locked -> open, started_at. True = this call opened it. */
  openTicket(ticketRunId: string, at: string): Promise<boolean>
  /** current_day = day only if it is lower now. */
  raiseDay(sprintRunId: string, day: number): Promise<void>
  /** completed_at where it is null. True = this call completed the sprint. */
  completeSprint(sprintRunId: string, at: string): Promise<boolean>
  /** Throttle: reconciled_at = now where it is null or older than `seconds`. True = the caller may reconcile. */
  claimReconcile(sprintRunId: string, seconds: number, now: Date): Promise<boolean>
  /**
   * The PR was merged without a passing report: pr_number and head_sha cleared, status in_progress, and the merged PR
   * (number and head) remembered in merged_pr_number / merged_head_sha, never replacing a newer merged PR (higher number). Only if the ticket still has this PR and is not done.
   */
  markMergedUnpassed(ticketRunId: string, pr: number, headSha: string): Promise<boolean>
  /** Numbers of all PRs of a sprint run that were merged without passing tests (history: feed rows `merged_unpassed`). */
  listUnpassedPrNumbers(sprintRunId: string): Promise<number[]>
  /** Merged PRs that did not pass the tests (`merged_head_sha` set, ticket in work) of a sprint run. */
  listUnpassedMerges(sprintRunId: string): Promise<UnpassedMerge[]>
  /** Insert ignoring a repeated dedupe_key. True = a row was added. */
  addActivity(activity: NewActivity): Promise<boolean>
}
