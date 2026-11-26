import type { TestsResult } from "@/lib/tickets/types"
import { dashboardCopy } from "@/lib/copy"

export type CriterionState = "not-run" | "passed" | "failed" | "skipped"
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
 * Without a current report every row is "not run yet".
 */
export function criteriaRows(criteria: ReadonlyArray<TicketCriterion>, report: TestsResult | null): CriterionRow[] {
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

export type Notice = { text: string; hard: boolean }

/** `SLOT-102` -> `102`, `AB1-102` -> `102` (the number follows the last hyphen). */
export const ticketNumber = (code: string): string => code.slice(code.lastIndexOf("-") + 1)

/**
 * Plaque instead of the summary for an error or a block ("Дополнения P6"). Only the block (tests or CI changed)
 * is a hard one (danger colour). Null when the report is missing or fine.
 */
export function noticeOf(report: TestsResult | null, code: string, prefix: string, type?: string): Notice | null {
  if (!report) return null
  const { notices } = dashboardCopy.ticket
  if (report.block_reason) return { text: notices.testsOrCiChanged, hard: true }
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
