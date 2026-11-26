// Pure: detects code of the reference solution (from the reviewer notes) in the text the model wrote.

/** Fragments shorter than this are too common to mean anything. */
const MIN_FRAGMENT = 20
/** From this length a shared stretch of this size is a leak; a shorter fragment is a leak only as a whole. */
const WINDOW = 40

export const collapse = (text: string): string => text.replace(/\s+/g, " ").trim()
/** Comparison form: all whitespace removed (`eq(a, b)` and `eq(a,b)` are the same), so lengths are counted without it. */
const squash = (text: string): string => text.replace(/\s+/g, "")
/** A fragment as compared: squashed, without leading dots (`.where(x)` and `where(x)` are the same). */
const normalizeFragment = (text: string): string => squash(text).replace(/^\.+/, "")

/** Code fragments of the notes: fenced blocks and inline `code`, whitespace collapsed, short ones dropped, duplicates removed. */
export function referenceFragments(notes: string | null): string[] {
  if (!notes) return []
  const found: string[] = []
  const withoutFences = notes.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    found.push(code)
    return " "
  })
  for (const m of withoutFences.matchAll(/`([^`\n]+)`/g)) found.push(m[1])
  return [...new Set(found.map(normalizeFragment).filter((f) => f.length >= MIN_FRAGMENT))]
}

/** Is a piece of the fragment in `text` and not in the student's own added lines? */
function leaksFragment(fragment: string, text: string, own: string): boolean {
  if (fragment.length < WINDOW) return text.includes(fragment) && !own.includes(fragment)
  for (let i = 0; i + WINDOW <= fragment.length; i++) {
    const piece = fragment.slice(i, i + WINDOW)
    if (text.includes(piece) && !own.includes(piece)) return true
  }
  return false
}

/**
 * True if any of the texts repeats code of the reference solution: a fragment of 40+ characters by any common stretch of 40, a fragment
 * of 20-39 characters as a whole. What the student wrote themselves (`addedLines` of the diff) does not count: Ana may name it.
 */
export function leaksReference(texts: ReadonlyArray<string>, notes: string | null, addedLines: string): boolean {
  const fragments = referenceFragments(notes)
  if (fragments.length === 0) return false
  const own = squash(addedLines)
  return texts.map(squash).some((text) => fragments.some((f) => leaksFragment(f, text, own)))
}
