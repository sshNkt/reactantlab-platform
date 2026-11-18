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
}

export type SprintTicket = { id: string; code: string; position: number }

export type TicketRun = {
  id: string
  user_id: string
  sprint_run_id: string
  ticket_id: string
  /** From `tickets.code`, e.g. SLOT-102. */
  code: string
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
  branch_pushed_at: string | null
  pushed_at: string | null
  attempts: number
  last_run_id: number | null
  last_run_attempt: number | null
  started_at: string | null
  merged_at: string | null
  tests_result: TestsResult | null
}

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
  block_reason: "tests_or_ci_modified" | null
  /** Over criteria that ran (not skipped), all suites. */
  passed: number
  total: number
  head_sha: string
  /**
   * The PR this report belongs to. Written by `ticket_apply_run` / `ticket_apply_merged_run` from their arguments. Reports counted
   * before the column existed may lack it (the migration fills in what it can): such a report never closes a ticket, because
   * `ticket_merge` needs the number to match. Hence the field may be missing or null and nothing may treat it as a PR.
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
  | "pr_not_linked"
  | "tests_result"
  | "tests_build_failed"
  | "tests_no_report"
  | "tests_blocked"
  | "merged"
  | "merged_unpassed"
  | "sprint_done"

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
export type ApplyTestRunOutcome = "applied" | "duplicate" | "stale"

/**
 * A PR that was merged without a passing report of its head (the ticket stays in progress, the PR is unlinked), as kept in
 * `ticket_runs.merged_head_sha` / `merged_pr_number`, so that a passing run that arrives later can still close the ticket.
 * The `merged_unpassed` feed row is the history line only.
 */
export type UnpassedMerge = { ticket_run_id: string; pr: number; head_sha: string }

/** What `ticket_link_pr` did: `linked` false = nothing changed (ticket not in work, base is not main, another PR). */
export type LinkPrOutcome = { linked: boolean; previous_pr: number | null; head_changed: boolean }
export type LinkPrInput = { pr: number; headSha: string; /** Base branch of the PR (`base.ref`): only `main` links. */ base: string; prBranch: string | null; mode?: LinkMode }

export type MergeTicketInput = { pr: number; headSha: string; mergedAt: string; repoUrl: string }
/** `done` closed now, `already_done` closed before, `unpassed` merged without a passing report, `ignored` no such ticket run / still locked. */
export type MergeTicketOutcome = "done" | "already_done" | "unpassed" | "ignored"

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
