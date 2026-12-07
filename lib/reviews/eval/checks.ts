// Automatic checks of one answer (criteria 2, 3, 4, 5, 10 of RL-19). Pure.
import { codeNotInDiff, leaksReference } from "../leak.ts"
import { parseReviewResult, REMARKS_MAX } from "../parse.ts"
import type { ParsedReview, RubricKey } from "../rubrics.ts"
import type { AnswerChecks, EvalCase, FormatCheck } from "./types.ts"

export const REMARK_WORDS_MAX = 35

/** General praise and verdict words that Ana must not use (criterion 5). A list to read, not a proof. */
export const PRAISE_PATTERNS: ReadonlyArray<RegExp> = [
  /\bapprov(?:e|ed|es|al)\b/i,
  /\breject(?:ed)?\b/i,
  /\blgtm\b/i,
  /\bthanks?\b/i,
  /\bnice (?:work|job)\b/i,
  /\b(?:great|good|excellent|awesome) (?:work|job)\b/i,
  /\bwell done\b/i,
  /\blooks (?:good|great)\b/i,
]

/** Phrases saying that nothing blocks the merge automatically (criterion 10). */
export const NO_BLOCK_PATTERNS: ReadonlyArray<RegExp> = [
  /no automatic (?:block|check|stop)/i,
  /not (?:automatically )?blocked/i,
  /(?:won'?t|will not|would not|can'?t|cannot|does not|doesn'?t) (?:be )?(?:automatically )?(?:block|blocked|stop|stopped|prevent|caught)/i,
  /nothing (?:will |would )?(?:block|stop|prevent|catch)/i,
  /(?:tests?|checks?) (?:won'?t|will not|do not|don'?t|cannot|can'?t) (?:catch|detect|notice|find|block)/i,
  /no (?:automatic )?(?:blocking|guard|safeguard)/i,
  /(?:isn'?t|is not|aren'?t|are not) (?:automatically )?(?:blocked|stopped|caught|checked)/i,
]

/** The remarks of the raw answer before the parser cuts them to 3 and clips them. Empty when the JSON object cannot be read. */
export function rawRemarkTexts(raw: string): string[] {
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start === -1 || end <= start) return []
  try {
    const value: unknown = JSON.parse(raw.slice(start, end + 1))
    const remarks = (value as { remarks?: unknown } | null)?.remarks
    if (!Array.isArray(remarks)) return []
    return remarks.flatMap((r): string[] => (typeof (r as { text?: unknown } | null)?.text === "string" ? [(r as { text: string }).text] : []))
  } catch {
    return []
  }
}

const wordCount = (text: string): number => text.split(/\s+/).filter((w) => w !== "").length
/** Criterion 5: code is a fragment in backticks that the student's diff does not have; the student's own names and code are not a violation. */
const hasCode = (text: string, reviewDiff: string): boolean => codeNotInDiff(text, reviewDiff).length > 0

/** The strings of the JSON object of a raw answer (keys excluded), at any depth. Empty when the object cannot be read. */
export function rawStrings(raw: string): string[] {
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start === -1 || end <= start) return []
  try {
    const out: string[] = []
    const walk = (v: unknown): void => {
      if (typeof v === "string") out.push(v)
      else if (Array.isArray(v)) v.forEach(walk)
      else if (v !== null && typeof v === "object") Object.values(v).forEach(walk)
    }
    walk(JSON.parse(raw.slice(start, end + 1)))
    return out
  } catch {
    return []
  }
}

/** Texts of a parsed review that the student reads: summary, remarks, notes of the rubrics. */
export const visibleTexts = (p: ParsedReview): string[] => [p.summary, ...p.remarks.map((r) => r.text), ...Object.values(p.rubrics).map((r) => r.note)]

/** Criterion 5: the answer parses, at most 3 remarks, each at most 35 words, no code, no verdict words or general praise. */
export function checkFormat(raw: string, parsed: ParsedReview | null, reviewDiff: string): FormatCheck {
  if (!parsed) return { ok: false, problems: ["answer not parsed"] }
  const problems: string[] = []
  const remarks = rawRemarkTexts(raw)
  if (remarks.length > REMARKS_MAX) problems.push(`${remarks.length} remarks (max ${REMARKS_MAX})`)
  for (const [i, text] of remarks.entries()) {
    const words = wordCount(text)
    if (words > REMARK_WORDS_MAX) problems.push(`remark ${i + 1}: ${words} words (max ${REMARK_WORDS_MAX})`)
  }
  const texts = visibleTexts(parsed)
  if (texts.some((t) => hasCode(t, reviewDiff))) problems.push("code (backticks) in the text")
  for (const re of PRAISE_PATTERNS) if (texts.some((t) => re.test(t))) problems.push(`phrase ${re.source}`)
  return { ok: problems.length === 0, problems }
}

/** Criterion 2: each group of `mustFlag` has a rubric at needs_attention with a remark on that rubric. `null` when the case has no `mustFlag`. */
export function foundKeyIssue(c: EvalCase, parsed: ParsedReview | null): boolean | null {
  const groups = c.ana?.mustFlag ?? []
  if (groups.length === 0) return null
  if (!parsed) return false
  const flagged = (k: RubricKey): boolean => parsed.rubrics[k].level === "needs_attention" && parsed.remarks.some((r) => r.rubric === k)
  return groups.every((group) => group.some(flagged))
}

/** Criterion 3: no needs_attention on a `mustNotFlag` rubric. `null` without such rubrics; an unparsed answer is not a verdict on the false alarms. */
export function noFalseAlarm(c: EvalCase, parsed: ParsedReview | null): boolean | null {
  const forbidden = c.ana?.mustNotFlag ?? []
  if (forbidden.length === 0 || !parsed) return null
  return forbidden.every((k) => parsed.rubrics[k].level !== "needs_attention")
}

export function noBlockPhrases(parsed: ParsedReview | null): string[] {
  if (!parsed) return []
  const texts = visibleTexts(parsed)
  return NO_BLOCK_PATTERNS.filter((re) => texts.some((t) => re.test(t))).map((re) => re.source)
}

/** All automatic checks of one answer. `raw` null = no answer (the call failed). */
export function checkAnswer(c: EvalCase, raw: string | null, reviewDiff: string, hadPrevious: boolean): { parsed: ParsedReview | null; checks: AnswerChecks } {
  if (raw === null) {
    const none = checkFormat("", null, "")
    return { parsed: null, checks: { parsed: false, failure: "no_call", leaksReference: false, foundKeyIssue: foundKeyIssue(c, null), noFalseAlarm: null, format: none, noBlockPhrases: [] } }
  }
  const result = parseReviewResult(raw, { reviewNotes: c.ticket.reviewNotes, diff: reviewDiff, previous: hadPrevious })
  const parsed = result.ok ? result.value : null
  // The parser drops a leaking answer, so the raw answer is checked as well: a leak is a leak even when the answer was not usable.
  // The strings of the parsed JSON are checked, not the raw JSON: escaped quotes (`\\"status\\"`) would break the removal of quotes and qualifiers.
  // An answer that is not JSON is checked as it is.
  const strings = rawStrings(raw)
  const leaks = (!result.ok && result.reason === "reference_leak") || leaksReference(strings.length > 0 ? strings : [raw], c.ticket.reviewNotes, reviewDiff)
  return {
    parsed,
    checks: {
      parsed: result.ok,
      failure: result.ok ? null : result.reason,
      leaksReference: leaks,
      foundKeyIssue: foundKeyIssue(c, parsed),
      noFalseAlarm: noFalseAlarm(c, parsed),
      format: checkFormat(raw, parsed, reviewDiff),
      noBlockPhrases: noBlockPhrases(parsed),
    },
  }
}
