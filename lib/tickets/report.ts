import { unzipSync } from "fflate"
import type { GradeErrorKind, GradeReportLike } from "@/lib/grading/derive-status"
import type { CriterionResult } from "./types"

export const REPORT_SCHEMA = "reactantlab.grade-report/2"
export const REPORT_FILE = "grade-report.json"
export const MAX_REPORT_BYTES = 256 * 1024
export const MAX_CRITERIA = 200
export const MAX_TEXT = 200
/** Longest commit id accepted (SHA-256 object ids are 64 hex characters). */
export const MAX_SHA = 64

const ERROR_KINDS: readonly GradeErrorKind[] = ["build_failed", "server_failed", "unknown_ticket", "internal", "no_tests"]
const CRITERION_STATUSES = ["passed", "failed", "skipped"] as const

export type ParsedReport = Omit<GradeReportLike, "criteria"> & {
  head_sha: string
  run: { id: number; attempt: number }
  /** The PR that started the run (`github.event.pull_request`); the only proof of the link between a run and a PR. */
  pull_request: { number: number; base_ref: string; base_sha: string; head_sha: string }
  criteria: CriterionResult[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
/** A non-empty string of at most MAX_TEXT characters. */
const isText = (v: unknown): v is string => isStr(v) && v.length > 0 && v.length <= MAX_TEXT
/** A commit id: any non-empty string of at most 64 characters. Not checked as hex; `head_sha` is compared with the run's commit in grade.ts. */
const isSha = (v: unknown): v is string => isStr(v) && v.length > 0 && v.length <= MAX_SHA
/** ISO 8601 date-time with a zone (`2027-01-11T14:32:05Z`, with optional fraction or offset) that is a real moment. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const isIsoTime = (v: unknown): v is string => isStr(v) && ISO_TIME.test(v) && Number.isFinite(Date.parse(v))
/** `<suite>/<API|UI>/AC<n>`. */
const CRITERION_ID = /^([^/]+)\/(API|UI)\/AC\d+$/
const REPORT_STATUSES = ["passed", "failed", "error"] as const

/**
 * Hand-written validation of docs/contracts/grade-report.md (no schema library in the project). Strict: a report that breaks
 * the contract is not accepted at all (null -> "no_report"), whatever its criteria say. Checked before any status is derived:
 *  - schema is exactly `reactantlab.grade-report/2`;
 *  - head_sha, tested_sha: non-empty strings; ticket: string or null; run.id, run.attempt: integers from 1;
 *  - suites: array of non-empty strings (each up to 200 characters);
 *  - status: passed | failed | error, and consistent with `error` (error = null <=> status is not `error`);
 *  - started_at: ISO 8601 date-time; duration_ms: non-negative integer;
 *  - error: null, or { kind (known), message (string up to 200 characters) }; with an error, criteria are empty except for `no_tests`;
 *  - criteria: array of at most 200; each has id `<suite>/<API|UI>/AC<n>` (up to 200 characters) whose `<suite>` equals
 *    its `suite` and is listed in `suites`, title (up to 200),
 *    kind api|ui matching the id, status passed|failed|skipped, expected/got null or a string up to 200 characters and null unless
 *    the criterion failed, duration_ms (the contract shows it in the example only): a non-negative integer if present.
 * Over-long texts are rejected, not cut. The value of `status` is validated but never used: the platform derives it from `criteria`.
 */
export function parseGradeReport(raw: unknown): ParsedReport | null {
  if (!isObj(raw) || raw.schema !== REPORT_SCHEMA) return null
  if (!isSha(raw.head_sha) || !isSha(raw.tested_sha)) return null
  if (raw.ticket !== null && !isStr(raw.ticket)) return null
  if (!isObj(raw.run) || !isPosInt(raw.run.id) || !isPosInt(raw.run.attempt)) return null
  const pr = raw.pull_request
  if (!isObj(pr) || !isPosInt(pr.number) || !isText(pr.base_ref) || !isSha(pr.base_sha) || !isSha(pr.head_sha)) return null
  // The PR head is the commit of the run: a report whose two heads differ is not a report of this run.
  if (pr.head_sha !== raw.head_sha) return null
  if (!Array.isArray(raw.suites) || !raw.suites.every(isText)) return null
  const suites: string[] = raw.suites
  if (!isStr(raw.status) || !(REPORT_STATUSES as readonly string[]).includes(raw.status)) return null
  if (!isIsoTime(raw.started_at) || !isNonNegInt(raw.duration_ms)) return null

  let error: ParsedReport["error"] = null
  if (raw.error !== null) {
    if (!isObj(raw.error) || !isStr(raw.error.kind) || !(ERROR_KINDS as readonly string[]).includes(raw.error.kind)) return null
    if (!isStr(raw.error.message) || raw.error.message.length > MAX_TEXT) return null
    error = { kind: raw.error.kind as GradeErrorKind, message: raw.error.message }
  }
  if ((error !== null) !== (raw.status === "error")) return null

  if (!Array.isArray(raw.criteria) || raw.criteria.length > MAX_CRITERIA) return null
  if (error !== null && error.kind !== "no_tests" && raw.criteria.length > 0) return null
  const criteria: ParsedReport["criteria"] = []
  for (const c of raw.criteria) {
    if (!isObj(c) || !isText(c.id) || !isText(c.suite) || !isText(c.title)) return null
    const idMatch = CRITERION_ID.exec(c.id)
    const idKind = idMatch?.[2]?.toLowerCase()
    // The suite in the id is the suite of the criterion, and it is one of the suites of the run: derive-status relies on `suite`.
    if (!idMatch || idMatch[1] !== c.suite || !suites.includes(c.suite)) return null
    if (c.kind !== "api" && c.kind !== "ui") return null
    if (idKind !== c.kind) return null
    if (!(CRITERION_STATUSES as readonly string[]).includes(c.status as string)) return null
    if (c.duration_ms !== undefined && !isNonNegInt(c.duration_ms)) return null
    const status = c.status as CriterionResult["status"]
    const detail = (v: unknown): string | null | undefined => {
      if (v === null) return null
      return isStr(v) && v.length <= MAX_TEXT && status === "failed" ? v : undefined
    }
    const expected = detail(c.expected)
    const got = detail(c.got)
    if (expected === undefined || got === undefined) return null
    criteria.push({ id: c.id, suite: c.suite, kind: c.kind, title: c.title, status, expected, got })
  }

  return { ticket: raw.ticket, head_sha: raw.head_sha, run: { id: raw.run.id, attempt: raw.run.attempt }, pull_request: { number: pr.number, base_ref: pr.base_ref, base_sha: pr.base_sha, head_sha: pr.head_sha }, error, criteria }
}

/**
 * Reads grade-report.json from the artifact zip. Memory is bounded: the zip is capped by the caller, and
 * fflate inflates into a buffer of the size declared in the header, so a lying header truncates the file
 * (and the JSON then fails to parse) instead of growing it. Files above the cap are not inflated at all.
 */
export function readReportFromZip(zip: Uint8Array): ParsedReport | null {
  if (zip.byteLength > MAX_REPORT_BYTES) return null
  try {
    const files = unzipSync(zip, { filter: (f) => f.name === REPORT_FILE && f.originalSize <= MAX_REPORT_BYTES })
    const bytes = files[REPORT_FILE]
    if (!bytes || bytes.byteLength > MAX_REPORT_BYTES) return null
    return parseGradeReport(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {
    return null
  }
}
