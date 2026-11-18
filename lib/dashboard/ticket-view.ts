import type { TestsResult, TicketRun, TicketStatus } from "@/lib/tickets/types"

/** Pure mapping of ticket runs to what the dashboard shows (board, home, ticket). No I/O. */

export type UiStatus = "todo" | "in-progress" | "in-review" | "done"
export type BoardColumn = UiStatus
export type TicketTypeKey = "bug-fix" | "feature" | "code-review"
export type TestsState = "passed" | "failed" | "running" | "error"
export type StepKey = "read" | "branch" | "push" | "pr" | "tests" | "merge"
export type StepState = "done" | "current" | "failed" | "todo"

export const STEP_KEYS: readonly StepKey[] = ["read", "branch", "push", "pr", "tests", "merge"]

type RunLike = Pick<TicketRun, "status" | "pr_number" | "head_sha" | "tests_result"> & { merged_head_sha?: string | null }

/** locked -> To Do; open and in_progress -> In Progress; in_review -> In Review; done -> Done. */
export function uiStatusOf(status: TicketStatus): UiStatus {
  switch (status) {
    case "locked":
      return "todo"
    case "open":
    case "in_progress":
      return "in-progress"
    case "in_review":
      return "in-review"
    case "done":
      return "done"
  }
}

const TYPE_KEYS: Record<string, TicketTypeKey> = { bugfix: "bug-fix", feature: "feature", code_review: "code-review" }

/** `tickets.type` -> label key. An unknown value falls back to Feature rather than breaking the board. */
export const typeKeyOf = (type: string): TicketTypeKey => TYPE_KEYS[type] ?? "feature"

/**
 * The stored report is current only while it belongs to the head commit of the PR. With no PR linked after a merge without
 * passing tests, the head of that merged PR (`merged_head_sha`) stands in, so its report stays visible (red Tests step)
 * until a new PR is linked.
 */
export function currentReport(run: Pick<TicketRun, "head_sha" | "tests_result"> & { merged_head_sha?: string | null }): TestsResult | null {
  const result = run.tests_result
  const head = run.head_sha ?? run.merged_head_sha ?? null
  if (!result || head === null || result.head_sha !== head) return null
  return result
}

/** Badge state: null without a PR; Running while there is no current report; Error for status error or a block. */
export function testsStateOf(run: RunLike): TestsState | null {
  if (run.pr_number === null) return null
  const report = currentReport(run)
  if (!report) return "running"
  if (report.block_reason || report.status === "error") return "error"
  return report.status
}

/** True for a hard block (tests or CI changed): the only kind of "error" that is shown in danger colour. */
export const isHardBlock = (report: TestsResult | null): boolean => report?.block_reason != null

type StepRun = RunLike & Pick<TicketRun, "read_at" | "branch_pushed_at" | "pushed_at">

/**
 * Six steps. Each is ticked by its own signal: Read (read_at), Branch (branch_pushed_at), Push (pushed_at), PR (pr_number),
 * Tests (current report passed; failed, error or a block -> failed), Merge (done). The first step that is not done is current,
 * unless Tests is failed (that one is the current step). A done ticket has all steps done; a locked one has none.
 * `viewing`: the page is open right now, which is the Read event itself (so the first render is not one step behind).
 */
export function stepsOf(run: StepRun, viewing = false): Array<{ key: StepKey; state: StepState }> {
  if (run.status === "done") return STEP_KEYS.map((key) => ({ key, state: "done" as const }))
  if (run.status === "locked") return STEP_KEYS.map((key) => ({ key, state: "todo" as const }))
  const report = currentReport(run)
  // Merged without passing tests and no new PR yet: Tests is red even when there is no report for that head.
  const mergedUnpassed = run.merged_head_sha != null && run.pr_number === null
  const tests: StepState | null = report ? (report.status === "passed" && !report.block_reason ? "done" : "failed") : mergedUnpassed ? "failed" : null
  const signals: Record<StepKey, StepState | null> = {
    read: run.read_at !== null || viewing ? "done" : null,
    branch: run.branch_pushed_at !== null ? "done" : null,
    push: run.pushed_at !== null ? "done" : null,
    pr: run.pr_number !== null ? "done" : null,
    tests,
    merge: null,
  }
  const firstOpen = STEP_KEYS.find((key) => signals[key] === null || signals[key] === "failed")
  return STEP_KEYS.map((key) => {
    const signal = signals[key]
    if (signal === "failed") return { key, state: "failed" as const }
    if (signal === "done") return { key, state: "done" as const }
    return { key, state: key === firstOpen ? ("current" as const) : ("todo" as const) }
  })
}

export const currentStepKey = (steps: ReadonlyArray<{ key: StepKey; state: StepState }>): StepKey | null =>
  steps.find((s) => s.state === "current" || s.state === "failed")?.key ?? null

export const COLUMN_ORDER: readonly BoardColumn[] = ["todo", "in-progress", "in-review", "done"]

export type BoardCard = {
  code: string
  title: string
  type: TicketTypeKey
  column: BoardColumn
  tests: TestsState | null
  /** The error is a hard block (tests or CI changed). */
  testsHard: boolean
  /** Code of the ticket that has to be merged first; set while the ticket is locked. */
  opensAfter: string | null
}

type CardSource = RunLike & { code: string; title: string; type: string; position: number }

/** Cards in sprint order; a locked card names the previous ticket by position. */
export function boardCards(tickets: ReadonlyArray<CardSource>): BoardCard[] {
  const sorted = [...tickets].sort((a, b) => a.position - b.position)
  return sorted.map((t, index) => ({
    code: t.code,
    title: t.title,
    type: typeKeyOf(t.type),
    column: uiStatusOf(t.status),
    tests: testsStateOf(t),
    testsHard: isHardBlock(currentReport(t)),
    opensAfter: t.status === "locked" ? (sorted[index - 1]?.code ?? null) : null,
  }))
}
