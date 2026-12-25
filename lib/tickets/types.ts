import type { DerivedErrorKind } from "@/lib/grading/derive-status"

export type TicketStatus = "locked" | "open" | "in_progress" | "in_review" | "done"
/** Statuses in which a ticket is being worked on (PR, pushes and test runs are accepted). */
export const WORKING_STATUSES: readonly TicketStatus[] = ["open", "in_progress", "in_review"]

export type SprintRunCtx = {
  id: string
  user_id: string
  sprint_id: string
  /** `sprints.position`: sprint number. */
  sprint_position: number
  /** Full name `owner/name`. */
  repo: string | null
  repo_id: number | null
  /** `projects.ticket_prefix` of the sprint's project, e.g. SLOT. */
  ticket_prefix: string
  current_day: number
  completed_at: string | null
  /** `sprint_runs.created_at`: when this run started (the "only open PR" rule ignores PRs created before it). */
  created_at: string
  /** RL-17: set when access to the repository was taken away (workflow incident). The reconcile and the review worker leave such a run alone. Absent = not set. */
  access_revoked_at?: string | null
}

export type SprintTicket = { id: string; code: string; position: number }

/** One record of `ticket_runs.branch_obs`. */
export type BranchObservation = { sha: string | null; at: string }

export type TicketRun = {
  id: string
  user_id: string
  sprint_run_id: string
  ticket_id: string
  /** From `tickets.code`, e.g. SLOT-102. */
  code: string
  /** From `tickets.type` (bugfix, feature, code_review). */
  type: string
  /** From `tickets.branch_name`: the ticket branch; for a ticket whose branch is not `<prefix>-NNN-…` (code_review) it is recognised by exact match. */
  branch_name: string
  position: number
  status: TicketStatus
  pr_number: number | null
  head_sha: string | null
  /** Head branch of the linked PR (`head.ref`); null without a PR (and for rows linked before this column existed). */
  pr_branch: string | null
  /** Head and number of a PR merged without passing tests, while the ticket is still in work (cleared on done and on a new PR). */
  merged_head_sha: string | null
  merged_pr_number: number | null
  branch: string | null
  /** Step Read: the ticket page was opened (set by the screen, not by GitHub events). */
  read_at: string | null
  /**
   * RL-25: what was last observed per branch of the ticket, with the time of the observation (`ticket_runs.branch_obs`):
   * { "<branch>": { sha, at } }; `sha` null = a tombstone, the branch was deleted. A write goes through only if it is newer (see reconcileBranches).
   */
  branch_obs: Record<string, BranchObservation>
  /** Derived from `branch_obs` (tombstones left out): last seen head sha per branch, { "<branch>": "<sha>" }. */
  branch_heads: Record<string, string>
  branch_pushed_at: string | null
  pushed_at: string | null
  attempts: number
  last_run_id: number | null
  last_run_attempt: number | null
  /**
   * Position of the last counted run WITHOUT a report (`no_report`), kept apart from `last_run_*` (the runs that are confirmed: counted
   * with a report, or blocked): a run without a report must never hide a valid run of the same head with a smaller id.
   */
  no_report_run_id: number | null
  no_report_run_attempt: number | null
  started_at: string | null
  merged_at: string | null
  tests_result: TestsResult | null
  /** From `tickets.scope_paths` (RL-30): masks of the files of the ticket; null = no "outside the ticket" check. */
  scope_paths: string[] | null
  /** From `tickets.outside_limit` (RL-30): the PR is blocked when MORE files than this are outside the masks. */
  outside_limit: number
}

/** Why a grade run is not counted (hard block). RL-30: the order of checks is secret, tests or CI, outside the ticket (lib/tickets/blocks.ts). */
export type GradeBlockReason = "tests_or_ci_modified" | "secret_in_code" | "diff_outside_ticket"
export const GRADE_BLOCK_REASONS: readonly GradeBlockReason[] = ["tests_or_ci_modified", "secret_in_code", "diff_outside_ticket"]
export const isGradeBlockReason = (v: unknown): v is GradeBlockReason => GRADE_BLOCK_REASONS.includes(v as GradeBlockReason)

/**
 * What the screen needs to say why a run is blocked (RL-30). Never the content of a secret: only file paths.
 * `secret_in_code`: `paths` = files with a secret (first MAX_BLOCK_PATHS), `count` = how many; `limit` null.
 * `diff_outside_ticket`: `paths` = files outside the ticket (first MAX_BLOCK_PATHS), `count` = how many, `limit` = the limit of the ticket.
 * `tests_or_ci_modified` (RL-68): `paths` = protected files of the PR (first MAX_BLOCK_PATHS), `count` = how many, `limit` null, `restorable` =
 * every one of them is in main and can be checked out from origin/main by name (see `decideBlock`). No detail when the list of PR files
 * was cut (paths unknown) and in reports made before RL-68.
 */
export type BlockDetail = { paths: string[]; count: number; limit: number | null; restorable?: boolean }

export type CriterionResult = {
  id: string
  suite: string
  kind: "api" | "ui"
  title: string
  status: "passed" | "failed" | "skipped"
  expected: string | null
  got: string | null
}

/**
 * `ticket_runs.tests_result` (jsonb). Written once per counted grade run; the previous value stays visible
 * until the next run, but is no longer current when `head_sha` differs from `ticket_runs.head_sha`.
 * Blocked run (tests or CI changed): status "error", error_kind null, block_reason set, criteria empty, passed/total 0.
 */
export type TestsResult = {
  version: 1
  /** Derived by the platform (lib/grading/derive-status.ts), never the status field of the report. */
  status: "passed" | "failed" | "error"
  error_kind: DerivedErrorKind | null
  block_reason: GradeBlockReason | null
  /** RL-30, RL-68: paths (and counts) for `secret_in_code`, `diff_outside_ticket` and `tests_or_ci_modified`; absent for other results. Never holds a secret. */
  block_detail?: BlockDetail
  /** Only criteria of the ticket's own suite (suite === ticket), not skipped. */
  passed: number
  total: number
  head_sha: string
  /**
   * The PR this report belongs to. Written by `ticket_apply_run` / `ticket_apply_merged_run` from their arguments. Reports counted
   * before the column existed, or counted before 20261119150000 (which removed the number from every stored report), lack it: such a
   * report never closes a ticket (`ticket_merge` needs the number to match) and is not shown as current. Hence the field may be
   * missing or null.
   */
  pr_number?: number | null
  ticket: string
  run: { id: number; attempt: number; url: string | null; completed_at: string }
  criteria: CriterionResult[]
}

export type ActivityKind =
  | "sprint_started"
  | "joined"
  | "branch_pushed"
  | "pr_opened"
  | "kai_pr_opened"
  | "pr_not_linked"
  | "tests_result"
  | "tests_build_failed"
  | "tests_no_report"
  | "tests_blocked"
  | "merged"
  | "merged_unpassed"
  | "sprint_done"
  | "standup_posted"
  | "review_approved"
  | "memory_noted"

export type NewActivity = {
  user_id: string
  sprint_run_id: string
  ticket_run_id: string | null
  kind: ActivityKind
  /** Parameters for the text (ticket code, PR number, branch, counts); never a ready string. */
  params: Record<string, string | number>
  /** External link (PR, repository); internal links are derived by the screen from params. */
  url: string | null
  /** Unique per user: a repeated event does not add a second row. */
  dedupe_key: string
}

export type ApplyTestRunInput = {
  /** The PR the run belongs to: counted only while the ticket still has exactly this PR linked. */
  pr: number
  headSha: string
  runId: number
  attempt: number
  result: TestsResult
  /** Status the ticket gets (computed by the domain from the result). */
  nextStatus: "in_review" | "in_progress"
  /** False for a blocked run (tests or CI changed): the run is marked as handled, but `attempts` does not grow. Default true. */
  countAttempt?: boolean
}
/** A fact of a block (RL-30), kept in `ticket_blocks` (insert only). `paths`: files with a secret or files outside the ticket; never a secret itself. */
export type NewTicketBlock = {
  user_id: string
  ticket_run_id: string
  head_sha: string
  pr_number: number
  reason: GradeBlockReason
  paths: string[]
}
export type ApplyTestRunOutcome = "applied" | "duplicate" | "stale"

/**
 * A PR that was merged without a passing report of its head (the ticket stays in progress, the PR is unlinked), as kept in
 * `ticket_runs.merged_head_sha` / `merged_pr_number`, so that a passing run that arrives later can still close the ticket.
 * The `merged_unpassed` feed row is the history line only.
 */
export type UnpassedMerge = { ticket_run_id: string; pr: number; head_sha: string }

/**
 * Why `ticket_link_pr` changed nothing. `stale`: the snapshot is older than the one recorded for this PR; `same_time_conflict`: same
 * time, different state (the caller re-reads the PR and repeats); the others are ordinary refusals.
 */
export type LinkRefusal = "not_found" | "not_working" | "base" | "stale" | "same_time_conflict" | "other_pr"
/** What `ticket_link_pr` did: `linked` false = nothing changed, `reason` says why (null when linked). */
export type LinkPrOutcome = {
  linked: boolean
  previous_pr: number | null
  head_changed: boolean
  reason: LinkRefusal | null
  /** Current revision of the ticket run row; only with `same_time_conflict` (the repeat sends it back as `expectedRevision`). */
  revision: number | null
}
/**
 * The revision a same-time conflict reported, with the ticket run it belongs to. Revisions of different rows are not comparable (each
 * starts at 0), so a repeat may use it only for the same row (`expectedRevisionFor`).
 */
export type ExpectedRevision = { ticketRunId: string; revision: number }
export type LinkPrInput = {
  pr: number
  headSha: string
  /** Base branch of the PR (`base.ref`): only `main` links. */
  base: string
  prBranch: string | null
  /** `updated_at` of the PR as GitHub returned it (get a pull request): orders snapshots of the same PR in the database. */
  observedAt: string
  /**
   * The snapshot was read again after a same-time conflict that reported this revision of the row: it may overwrite a record of the same
   * second only if the row is still at this revision (database `p_expected_revision`).
   */
  expectedRevision?: number
  mode?: LinkMode
}

/** `ticket_unlink_pr`: `reason` only when nothing changed because of the snapshot's time. */
export type UnlinkOutcome = { unlinked: boolean; reason: "stale" | "same_time_conflict" | null; /** With `same_time_conflict` only. */ revision: number | null }

export type MergeTicketInput = { pr: number; headSha: string; mergedAt: string; repoUrl: string; /** `updated_at` of the PR snapshot, see LinkPrInput. */ observedAt: string }
/**
 * `done` closed now, `already_done` closed before, `unpassed` merged without a passing report, `ignored` no such ticket run / still locked,
 * `stale` an older snapshot than the recorded one (nothing written). A merge has no same-time conflict: it is terminal.
 */
export type MergeTicketOutcome = "done" | "already_done" | "unpassed" | "ignored" | "stale"

export type MergedRunInput = {
  pr: number
  headSha: string
  prBranch: string | null
  runId: number
  attempt: number
  result: TestsResult
  mergedAt: string
  repoUrl: string
  testsUrl: string | null
}
export type MergedRunOutcome = "done" | "stale" | "duplicate"

export type SettleOutcome = { opened: boolean; completed: boolean }

/** How `linkPr` treats a ticket that already has a PR: keep it (default), or replace an older one only (lower number). */
export type LinkMode = "keep" | "newer"
