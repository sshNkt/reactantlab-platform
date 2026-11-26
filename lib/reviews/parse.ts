import { leaksReference, collapse } from "./leak.ts"
import { isLevel, RUBRIC_KEYS, toRemarks, type Level, type ParsedReview, type Remark, type RubricEntry, type RubricKey } from "./rubrics.ts"

export type ParseContext = {
  /** The internal reviewer notes of the ticket: the source of the reference fragments. */
  reviewNotes: string | null
  /** Added lines of the diff (see addedLines): what the student wrote may be named by Ana. */
  addedLines: string
}

export type ParseFailure = "no_json" | "bad_json" | "missing_rubric" | "bad_level" | "empty_summary" | "reference_leak"

export const SUMMARY_MAX = 300
export const NOTE_MAX = 160
export const REMARK_MAX = 200
export const REMARKS_MAX = 3

/** At most `max` characters, cut at a word boundary, with an ellipsis when cut. Whitespace is collapsed first. */
export function clip(text: string, max: number): string {
  const flat = collapse(text)
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  const base = space > max / 2 ? cut.slice(0, space) : cut
  return `${base.replace(/[\s,;:.\-–—]+$/, "")}…`
}

/** The JSON object of the answer: from the first `{` to the last `}` (this also drops a ``` fence and text around the object). */
function extractObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; reason: ParseFailure } {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1) return { ok: false, reason: "no_json" }
  if (end <= start) return { ok: false, reason: "bad_json" }
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1))
    if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "bad_json" }
    return { ok: true, value: value as Record<string, unknown> }
  } catch {
    return { ok: false, reason: "bad_json" }
  }
}

type Rubrics = Record<RubricKey, { level: Level; note: string }>

function readRubrics(raw: unknown): { ok: true; value: Rubrics } | { ok: false; reason: ParseFailure } {
  if (typeof raw !== "object" || raw === null) return { ok: false, reason: "missing_rubric" }
  const entries: Partial<Rubrics> = {}
  for (const key of RUBRIC_KEYS) {
    const entry = (raw as Record<string, unknown>)[key]
    if (typeof entry !== "object" || entry === null) return { ok: false, reason: "missing_rubric" }
    const { level, note } = entry as { level?: unknown; note?: unknown }
    if (!isLevel(level)) return { ok: false, reason: "bad_level" }
    entries[key] = { level, note: typeof note === "string" ? collapse(note) : "" }
  }
  return { ok: true, value: entries as Rubrics }
}

/** needs_attention always comes with a remark of its rubric: the note becomes the remark while there is room, otherwise the level drops to could_improve. */
export function ensureRemarks(rubrics: Rubrics, remarks: Remark[]): { rubrics: Rubrics; remarks: Remark[] } {
  const outRemarks = [...remarks]
  const outRubrics = { ...rubrics }
  for (const key of RUBRIC_KEYS) {
    const entry = rubrics[key]
    if (entry.level !== "needs_attention" || outRemarks.some((r) => r.rubric === key)) continue
    if (outRemarks.length < REMARKS_MAX && entry.note !== "") {
      outRemarks.push({ rubric: key, text: entry.note })
      console.warn("[reviews] remark_added")
    } else {
      outRubrics[key] = { ...entry, level: "could_improve" }
      console.warn("[reviews] downgraded")
    }
  }
  return { rubrics: outRubrics, remarks: outRemarks }
}

/** Parse without logging: the value or a failure code. Extra keys of the answer (verdict, approve, ...) are never read. */
export function parseReviewResult(text: string, ctx: ParseContext): { ok: true; value: ParsedReview } | { ok: false; reason: ParseFailure } {
  const obj = extractObject(text)
  if (!obj.ok) return obj
  const rubrics = readRubrics(obj.value.rubrics)
  if (!rubrics.ok) return rubrics
  const summary = typeof obj.value.summary === "string" ? collapse(obj.value.summary) : ""
  if (summary === "") return { ok: false, reason: "empty_summary" }

  const remarks = toRemarks(obj.value.remarks)
    .slice(0, REMARKS_MAX)
    .map((r) => ({ rubric: r.rubric, text: collapse(r.text) }))
  const texts = [summary, ...remarks.map((r) => r.text), ...RUBRIC_KEYS.map((k) => rubrics.value[k].note)]
  if (leaksReference(texts, ctx.reviewNotes, ctx.addedLines)) return { ok: false, reason: "reference_leak" }

  const clippedRubrics = Object.fromEntries(RUBRIC_KEYS.map((k) => [k, { level: rubrics.value[k].level, note: clip(rubrics.value[k].note, NOTE_MAX) } satisfies RubricEntry])) as Rubrics
  const clippedRemarks = remarks.map((r) => ({ rubric: r.rubric, text: clip(r.text, REMARK_MAX) }))
  const fixed = ensureRemarks(clippedRubrics, clippedRemarks)
  return { ok: true, value: { summary: clip(summary, SUMMARY_MAX), remarks: fixed.remarks, rubrics: fixed.rubrics } }
}

/** null = the answer cannot be used. Logs only the reason code, never any text of the answer. */
export function parseReview(text: string, ctx: ParseContext): ParsedReview | null {
  const result = parseReviewResult(text, ctx)
  if (result.ok) return result.value
  console.warn(`[reviews] parse_failed reason=${result.reason}`)
  return null
}
