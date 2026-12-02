import type {
  ApplyTestRunInput,
  ApplyTestRunOutcome,
  NewActivity,
  NewTicketBlock,
  SprintRunCtx,
  SprintTicket,
  TicketRun,
  LinkPrInput,
  LinkPrOutcome,
  UnlinkOutcome,
  MergeTicketInput,
  MergeTicketOutcome,
  MergedRunInput,
  MergedRunOutcome,
  SettleOutcome,
  UnpassedMerge,
} from "./types"

/**
 * Persistence of the ticket loop. The key transitions (link / unlink a PR, count a grade run, merge, settle the sprint) are
 * database functions (supabase/migrations/20261119120000_ticket_transitions.sql): each is one transaction that checks its
 * conditions at the moment of the write, so a repeated, late or concurrent event cannot undo or duplicate another one.
 * The other writes are single conditional statements. Implementation: ./supabase-store.ts.
 */
export type TicketStore = {
  /** Active (not completed) run on this GitHub repository; with two sprints in one repo, the lower sprint position. */
  findActiveSprintRun(repoId: number): Promise<SprintRunCtx | null>
  findActiveSprintRunForUser(userId: string): Promise<SprintRunCtx | null>
  /**
   * Active runs (completed_at is null, repository set) for the periodic sweep, at most `limit`: runs never reconciled first
   * (reconciled_at null), then the least recently reconciled.
   */
  listActiveSprintRuns(limit: number): Promise<SprintRunCtx[]>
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
  /**
   * `ticket_record_branch_head` (RL-25): records what was observed at `observedAt` (the time BEFORE GitHub was read) for the branch, in one
   * statement under the row lock. Written only if the observation is newer than the recorded one of that branch (equal = stale); the same
   * sha again moves nothing. `sha` null = the branch was deleted (a tombstone). `observedAt` more than 5 minutes ahead of the database is refused (throws).
   * `changed`: the record changed; `stale`: an equal or newer observation was there, nothing written.
   */
  recordBranchHead(ticketRunId: string, branch: string, sha: string | null, observedAt: Date): Promise<{ changed: boolean; stale: boolean }>
  /** Reads (no write) whether an observation of `branch` made at `observedAt` would be stale now: the check before a push is recorded. */
  isBranchObservationStale(ticketRunId: string, branch: string, observedAt: Date): Promise<boolean>
  /** Last push with commits wins (older timestamps do not overwrite newer ones). */
  recordPush(ticketRunId: string, at: string): Promise<void>
  /** open -> in_progress. */
  markInProgress(ticketRunId: string): Promise<void>
  /**
   * `ticket_link_pr`: binds the PR and its head. Only while the ticket is in work, only for a PR into `main`, and only if
   * the ticket has no other PR, unless `mode` allows replacing: "newer" = only an older PR (lower number).
   * open -> in_progress; a new head takes in_review back to in_progress. `linked` false = nothing changed (`reason` says why).
   * A snapshot older than the one recorded for the same PR (`input.observedAt`) is refused as `stale`; the same time with another state as `same_time_conflict` (with the current `revision`; the repeat passes it as `expectedRevision`).
   */
  linkPr(ticketRunId: string, input: LinkPrInput): Promise<LinkPrOutcome>
  /**
   * `ticket_unlink_pr`: PR closed without merge: pr_number and head_sha cleared, status in_progress. Only if the ticket still has this PR and is not done.
   * `observedAt` = `updated_at` of the closed snapshot; refused as stale / same_time_conflict like `linkPr`; `expectedRevision` as in `LinkPrInput`.
   */
  unlinkPr(ticketRunId: string, pr: number, observedAt: string, expectedRevision?: number): Promise<UnlinkOutcome>
  /**
   * `ticket_apply_run`: counts one grade run (tests_result with pr_number, attempts + 1, last_run_*, status) only if the
   * ticket is in work, still has PR `input.pr` linked at head `input.headSha`, and (runId, attempt) is newer than the last counted run.
   * A result without a report (`error_kind: "no_report"`, no block) has its own position (`no_report_run_*`): it never moves `last_run_*`
   * and never replaces a result of the same PR and head that is not a no_report (decided under the lock in the database).
   */
  applyTestRun(ticketRunId: string, input: ApplyTestRunInput): Promise<ApplyTestRunOutcome>
  /**
   * RL-30: remembers that a PR head was blocked (`ticket_blocks`, insert only). The same (ticket run, head, reason) is written once:
   * a repeat changes nothing, so the reconcile may call it again.
   */
  recordBlock(input: NewTicketBlock): Promise<void>
  /**
   * `ticket_merge`: the PR was merged. Passing report for exactly this PR and head -> ticket done + feed row `merged` + sprint
   * settled, in one transaction; otherwise the merge is remembered (feed row `merged_unpassed`, PR unlinked, ticket in progress).
   * `input.observedAt` is ordered like in `linkPr` (`stale` writes nothing).
   */
  mergeTicket(ticketRunId: string, input: MergeTicketInput): Promise<MergeTicketOutcome>
  /** `ticket_apply_merged_run`: a late pass for the head of a PR merged without one: result counted and the ticket closed, in one transaction. */
  applyMergedRun(ticketRunId: string, input: MergedRunInput): Promise<MergedRunOutcome>
  /** `sprint_settle`: opens the next ticket, raises the day, completes the sprint; idempotent (the reconcile heals with it). */
  settleSprint(sprintRunId: string): Promise<SettleOutcome>
  /** Throttle: reconciled_at = now where it is null or older than `seconds`. True = the caller may reconcile. */
  claimReconcile(sprintRunId: string, seconds: number, now: Date): Promise<boolean>
  /** Numbers of all PRs of a sprint run that were merged without passing tests (history: feed rows `merged_unpassed`). */
  listUnpassedPrNumbers(sprintRunId: string): Promise<number[]>
  /** Merged PRs that did not pass the tests (`merged_head_sha` set, ticket in work) of a sprint run. */
  listUnpassedMerges(sprintRunId: string): Promise<UnpassedMerge[]>
  /** Insert ignoring a repeated dedupe_key. True = a row was added. */
  addActivity(activity: NewActivity): Promise<boolean>
}
