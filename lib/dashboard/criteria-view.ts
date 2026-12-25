import type { BlockDetail, TestsResult } from "@/lib/tickets/types"
import { dashboardCopy } from "@/lib/copy"
import { MAX_PATH_CHARS, isBlockedPath } from "@/lib/tickets/blocks"

/** "not-counted": the current report is blocked (secret in code, tests or CI changed, ...): the run was not counted, so no criterion has a result. */
export type CriterionState = "not-run" | "not-counted" | "passed" | "failed" | "skipped"
export type CriterionRow = { id: string; text: string; state: CriterionState; detail: string | null }
export type TicketCriterion = { id: string; text: string }

/** `tickets.acceptance_criteria` (jsonb) -> list; anything that is not `{ id, text }` strings is dropped. */
export function parseCriteria(value: unknown): TicketCriterion[] {
  if (!Array.isArray(value)) return []
  const out: TicketCriterion[] = []
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue
    const { id, text } = item as { id?: unknown; text?: unknown }
    if (typeof id === "string" && typeof text === "string") out.push({ id, text })
  }
  return out
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null

/** `ticket_runs.tests_result` (jsonb, written by the platform) -> typed value, or null if the shape is not recognised. */
export function asTestsResult(value: unknown): TestsResult | null {
  if (!isObject(value)) return null
  const { status, head_sha, criteria, run, passed, total } = value
  if (status !== "passed" && status !== "failed" && status !== "error") return null
  if (typeof head_sha !== "string" || !Array.isArray(criteria) || !isObject(run)) return null
  if (typeof passed !== "number" || typeof total !== "number") return null
  return value as unknown as TestsResult
}

const detailOf = (expected: string | null, got: string | null): string | null =>
  expected === null && got === null ? null : `expected ${expected ?? ""}, got ${got ?? ""}`

/**
 * Criteria of the ticket with the result from the current report by id (not in the report -> not run yet).
 * Red criteria of other suites (regressions) follow as extra rows; their text is the id itself.
 * Without a current report every row is "not run yet". Under a blocked report (`block_reason`) every criterion of the ticket is "not counted"
 * (RL-27, ТЗ дашборд, «Тикет»); a blocked report has no criteria of its own, so there are no regression rows.
 */
export function criteriaRows(criteria: ReadonlyArray<TicketCriterion>, report: TestsResult | null): CriterionRow[] {
  if (report?.block_reason) return criteria.map((c) => ({ id: c.id, text: c.text, state: "not-counted", detail: null }))
  const byId = new Map((report?.criteria ?? []).map((c) => [c.id, c]))
  const rows: CriterionRow[] = criteria.map((c) => {
    const hit = byId.get(c.id)
    if (!hit) return { id: c.id, text: c.text, state: "not-run", detail: null }
    return {
      id: c.id,
      text: c.text,
      state: hit.status,
      detail: hit.status === "failed" ? detailOf(hit.expected, hit.got) : null,
    }
  })
  const own = new Set(criteria.map((c) => c.id))
  for (const c of report?.criteria ?? []) {
    if (c.status !== "failed" || own.has(c.id)) continue
    rows.push({ id: c.id, text: c.id, state: "failed", detail: detailOf(c.expected, c.got) })
  }
  return rows
}

/** `commands`: shell commands shown under the text (RL-68, protected files); absent for other notices. */
export type Notice = { text: string; hard: boolean; commands?: string[] }

/** `SLOT-102` -> `102`, `AB1-102` -> `102` (the number follows the last hyphen). */
export const ticketNumber = (code: string): string => code.slice(code.lastIndexOf("-") + 1)

/** How many paths the text of a block shows before "and {k} more". */
export const SHOWN_BLOCK_PATHS = 5

/** Stored data is not trusted: `restorable` is true only as the boolean `true`. */
const asBlockDetail = (report: TestsResult): BlockDetail & { restorable: boolean } => {
  const d = report.block_detail
  const paths = d && Array.isArray(d.paths) ? d.paths.filter((p): p is string => typeof p === "string") : []
  return {
    paths,
    count: d && typeof d.count === "number" ? Math.max(d.count, paths.length) : paths.length,
    limit: d && typeof d.limit === "number" ? d.limit : null,
    restorable: d?.restorable === true,
  }
}

/** A path that can stand in a shell command as is: Latin letters, digits, `.`, `_`, `-`, `/`; every `/`-segment non-empty and not `.` or `..` (so no `.`, `a//b`, leading or trailing `/`), no `-` first, shorter than the stored limit (a path of the limit length or longer may have been cut). */
export const isSafeRepoPath = (p: string): boolean =>
  p.length > 0 &&
  p.length < MAX_PATH_CHARS &&
  /^[A-Za-z0-9._/-]+$/.test(p) &&
  !p.startsWith("-") &&
  p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..")

/**
 * RL-68: the four commands that restore protected files from main, or null. Only when the block is `tests_or_ci_modified`, `restorable` is
 * true, all paths are known (`count` equals the number of paths: no cut by 20) and each path is safe for a command line and is a protected file. An incomplete
 * command would not lift the block, so there are none in any other case.
 */
export function restoreCommandsOf(report: TestsResult | null): string[] | null {
  if (report?.block_reason !== "tests_or_ci_modified") return null
  const { paths, count, restorable } = asBlockDetail(report)
  if (!restorable || paths.length === 0 || count !== paths.length || !paths.every((p) => isSafeRepoPath(p) && isBlockedPath(p))) return null
  return dashboardCopy.ticket.notices.restoreCommands(paths.join(" "))
}

const pathsText = (paths: readonly string[], count: number): string => {
  const shown = paths.slice(0, SHOWN_BLOCK_PATHS)
  const rest = count - shown.length
  return `${shown.join(", ")}${rest > 0 ? ` ${dashboardCopy.ticket.notices.andMore(rest)}` : ""}`
}

/**
 * The text of a hard block (RL-30, ТЗ дашборд «Блокировки secret_in_code и diff_outside_ticket»), from the report of the current head.
 * Paths come from the report (`block_detail`), never a secret. Used by the plaque of the ticket and by the card of Ana's review.
 */
export function blockText(report: TestsResult, code: string): string | null {
  const { notices } = dashboardCopy.ticket
  switch (report.block_reason) {
    case "tests_or_ci_modified": {
      const { paths, count } = asBlockDetail(report)
      return paths.length === 0 ? notices.testsOrCiChanged : notices.protectedFiles(pathsText(paths, count))
    }
    case "secret_in_code": {
      const { paths, count } = asBlockDetail(report)
      if (paths.length === 0) return notices.secretInCodeNoFiles
      const rest = count - 1
      return notices.secretInCode(`${paths[0]}${rest > 0 ? ` ${notices.andMore(rest)}` : ""}`)
    }
    case "diff_outside_ticket": {
      const { paths, count, limit } = asBlockDetail(report)
      if (paths.length === 0) return notices.diffOutsideTicketNoFiles(code)
      return notices.diffOutsideTicket(count, code, limit ?? 0, pathsText(paths, count))
    }
    default:
      return null
  }
}

/**
 * Plaque instead of the summary for an error or a block ("Дополнения P6"). Only the block (tests or CI changed)
 * is a hard one (danger colour). Null when the report is missing or fine.
 */
export function noticeOf(report: TestsResult | null, code: string, prefix: string, type?: string): Notice | null {
  if (!report) return null
  const { notices } = dashboardCopy.ticket
  if (report.block_reason) {
    const text = blockText(report, code)
    if (text !== null) {
      const commands = restoreCommandsOf(report)
      return commands ? { text, hard: true, commands } : { text, hard: true }
    }
  }
  if (report.status !== "error") return null
  switch (report.error_kind) {
    case "build_failed":
      return { text: notices.buildFailed, hard: false }
    case "no_tests":
      // code_review: the branch is Kai's, the tests are chosen by the code in the PR title.
      return { text: type === "code_review" ? notices.noTestsKai(code) : notices.noTests(prefix.toLowerCase(), ticketNumber(code)), hard: false }
    default:
      // no_report, server_failed, unknown_ticket, internal (and an error without a kind).
      return { text: notices.testsNotRun, hard: false }
  }
}

/** "14:32" in the given time zone (undefined = the runtime's own). */
export function formatClock(iso: string, timeZone?: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso))
}

/** `tickets.ai_tip` -> the tip text, or null when the field is empty (after trim). */
export const aiTipOf = (value: string | null | undefined): string | null => (value?.trim() ? value.trim() : null)
