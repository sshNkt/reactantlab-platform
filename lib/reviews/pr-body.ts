import type { ParsedReview } from "./rubrics.ts"

export const SIGNATURE = "— Ana, Tech Lead"
/** Verbatim from the spec (ТЗ дашборд, "Ревью Ana"). Added by the code, after the sanitizing, never by the model. */
export const ADVISORY = "These don't block your merge. Tests do."

const ZERO_WIDTH = "​"

/** `@name`, `#123` and `GH-123` (any case) get a zero-width space. Applied to the whole text, `code` included (see defuse). */
const breakReferences = (text: string): string =>
  text.replace(/@(?=\w)/g, `@${ZERO_WIDTH}`).replace(/#(?=\d)/g, `#${ZERO_WIDTH}`).replace(/\b(gh)-(?=\d)/gi, `$1${ZERO_WIDTH}-`)

/**
 * Pings and references are broken EVERYWHERE, also inside what we take for `code`: our reading of backticks does not match GitHub's
 * (an odd run such as "` @name ``" is code for us and not for GitHub), so a live `@name` must not depend on it.
 * Outside `code` the brackets become entities; inside (shown literally, an entity would show literally) they become look-alikes.
 */
const defuse = (text: string): string =>
  breakReferences(text)
    .split(/(`[^`\n]*`)/)
    .map((part, i) => (i % 2 === 1 ? part.replaceAll("<", "‹").replaceAll(">", "›") : part.replaceAll("<", "&lt;").replaceAll(">", "&gt;")))
    .join("")

/**
 * A field of the model, made safe for a comment on GitHub: one line, no images, no links (the text of a link stays), no bare URLs,
 * no HTML, no pings (`@name`) and no references (`#123`, `GH-123`), also inside `code`. Inline `code` stays.
 * Documentation of what GitHub turns into a link, a ping or a reference: https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax
 */
export function sanitizeField(text: string): string {
  const flat = text
    .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, "")
    .replace(/\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S*/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#{1,6}\s+/, "")
  return defuse(flat)
}

/** The comment of the approve: summary, remarks as a list, the signature, and the advisory line (`<sub>` is ours, added after the sanitizing). */
export function buildPrBody(review: Pick<ParsedReview, "summary" | "remarks">): string {
  const remarks = review.remarks.map((r) => `- ${sanitizeField(r.text)}`)
  const parts = [sanitizeField(review.summary), ...(remarks.length > 0 ? [remarks.join("\n")] : []), SIGNATURE, `<sub>${ADVISORY}</sub>`]
  return parts.join("\n\n")
}
