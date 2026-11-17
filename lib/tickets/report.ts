import { unzipSync } from "fflate"
import type { GradeErrorKind, GradeReportLike } from "@/lib/grading/derive-status"
import type { CriterionResult } from "./types"

export const REPORT_SCHEMA = "reactantlab.grade-report/1"
export const REPORT_FILE = "grade-report.json"
export const MAX_REPORT_BYTES = 256 * 1024
export const MAX_CRITERIA = 200
export const MAX_TEXT = 200

const ERROR_KINDS: readonly GradeErrorKind[] = ["build_failed", "server_failed", "unknown_ticket", "internal", "no_tests"]
const CRITERION_STATUSES = ["passed", "failed", "skipped"] as const

export type ParsedReport = Omit<GradeReportLike, "criteria"> & {
  head_sha: string
  run: { id: number; attempt: number }
  criteria: CriterionResult[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0
const clip = (v: string) => (v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v)
const clipOrNull = (v: unknown) => (isStr(v) ? clip(v) : null)

/**
 * Hand-written validation of docs/contracts/grade-report.md (no schema library in the project).
 * Wrong schema version, wrong types, more than 200 criteria or an unknown error kind -> null.
 * Over-long texts are not rejected but cut to 200 characters. The `status` field is not read at all.
 */
export function parseGradeReport(raw: unknown): ParsedReport | null {
  if (!isObj(raw) || raw.schema !== REPORT_SCHEMA) return null
  if (!isStr(raw.head_sha) || raw.head_sha.length === 0) return null
  if (raw.ticket !== null && !isStr(raw.ticket)) return null
  if (!isObj(raw.run) || !isPosInt(raw.run.id) || !isPosInt(raw.run.attempt)) return null

  let error: ParsedReport["error"] = null
  if (raw.error !== null) {
    if (!isObj(raw.error) || !isStr(raw.error.kind) || !(ERROR_KINDS as readonly string[]).includes(raw.error.kind)) return null
    error = { kind: raw.error.kind as GradeErrorKind, message: isStr(raw.error.message) ? clip(raw.error.message) : "" }
  }

  if (!Array.isArray(raw.criteria) || raw.criteria.length > MAX_CRITERIA) return null
  const criteria: ParsedReport["criteria"] = []
  for (const c of raw.criteria) {
    if (!isObj(c) || !isStr(c.id) || !isStr(c.suite) || !isStr(c.title)) return null
    if (c.kind !== "api" && c.kind !== "ui") return null
    if (!(CRITERION_STATUSES as readonly string[]).includes(c.status as string)) return null
    criteria.push({
      id: clip(c.id),
      suite: clip(c.suite),
      kind: c.kind,
      title: clip(c.title),
      status: c.status as CriterionResult["status"],
      expected: clipOrNull(c.expected),
      got: clipOrNull(c.got),
    })
  }

  return { ticket: raw.ticket, head_sha: raw.head_sha, run: { id: raw.run.id, attempt: raw.run.attempt }, error, criteria }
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
