// Pure: detects code of the reference solution (from the reviewer notes) in the text the model wrote.
import { diffCode } from "./diff.ts"

/** Fragments shorter than this (normalized) are too common to mean anything. */
const MIN_FRAGMENT = 15
/** Length of the sliding window: a stretch of this many characters of a fragment in Ana's text, absent from the diff, is a leak. */
const WINDOW = 15
/**
 * A window counts only if it has at least one of these characters (see hasCodeChar for brackets at its edge). Why: file paths, endpoints and column names (`lib/services.ts`,
 * `GET /api/services`, `services.isActive`) are in the reviewer notes too, but Ana must be able to name them; what makes code a solution
 * is the syntax around them (calls, comparisons, blocks).
 */
const CODE_CHARS = /[()=!<>{};]/
/** Commands of the ticket (`npm test -- --ticket SLOT-101`), not solution code: not checked. */
const COMMAND = /^(npm|npx|git)\b/

export const collapse = (text: string): string => text.replace(/\s+/g, " ").trim()
/**
 * Comparison form, applied the same way to the notes fragments, Ana's text and the student's diff code: all whitespace removed (`eq(a, b)` and `eq(a,b)` are the same),
 * identifier quotes (`"` and backtick) removed, lower case, and table/object qualifiers (`bookings.status` -> `status`) dropped. Both sides are normalized alike,
 * so a real leak written in another case, with other quotes or without a qualifier is still caught, and student code that quotes or qualifies identifiers
 * (`WHERE "bookings"."status" = 'active'`) is not mistaken for a leak when Ana writes the same condition plainly (`WHERE status = 'active'`).
 * Single quotes (SQL string literals) stay. Lengths (MIN_FRAGMENT, WINDOW) are counted on this form.
 */
const normalize = (text: string): string =>
  text
    .replace(/["`]/g, "")
    .toLowerCase()
    // before whitespace is removed: `where bookings.status` must not read as the qualifier `wherebookings.`
    .replace(/\b[a-z_][a-z0-9_$]*\.(?=[a-z_$])/g, "")
    .replace(/\s+/g, "")

/** A fragment as compared: normalized, without leading dots (`.where(x)` and `where(x)` are the same). */
const normalizeFragment = (text: string): string => normalize(text).replace(/^\.+/, "")

/** Code fragments of the notes: fenced blocks and inline `code`, normalized, short ones and commands (npm, npx, git) dropped, duplicates removed. */
export function referenceFragments(notes: string | null): string[] {
  if (!notes) return []
  const found: string[] = []
  const withoutFences = notes.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    found.push(code)
    return " "
  })
  for (const m of withoutFences.matchAll(/`([^`\n]+)`/g)) found.push(m[1])
  return [...new Set(found.filter((f) => !COMMAND.test(f.trim())).map(normalizeFragment).filter((f) => f.length >= MIN_FRAGMENT))]
}

/** A code character counts inside the window, or at its edge when it is not a bracket (a bracket at the edge is often just the end of a quoted name: `(services.isActive)`). */
const hasCodeChar = (piece: string): boolean => CODE_CHARS.test(piece.slice(1, -1)) || /[=!<>{};]/.test(piece[0] + piece[piece.length - 1])

/** Is a window of the fragment in `text` and not in the student's diff? */
function leaksFragment(fragment: string, text: string, diff: string): boolean {
  for (let i = 0; i + WINDOW <= fragment.length; i++) {
    const piece = fragment.slice(i, i + WINDOW)
    if (hasCodeChar(piece) && text.includes(piece) && !diff.includes(piece)) return true
  }
  return false
}

/**
 * True if any of the texts repeats a stretch of 15 characters (with a code character) of code from the reference solution that the student's diff does not have
 * (the whole diff counts: added, removed and context lines, without the +/-/space markers, so code the student split over lines still matches). Code that is already in the diff may be quoted by Ana.
 */
export function leaksReference(texts: ReadonlyArray<string>, notes: string | null, diff: string): boolean {
  const fragments = referenceFragments(notes)
  if (fragments.length === 0) return false
  const own = normalize(diffCode(diff))
  return texts.map(normalize).some((text) => fragments.some((f) => leaksFragment(f, text, own)))
}
