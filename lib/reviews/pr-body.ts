import type { ParsedReview } from "./rubrics.ts"

export const SIGNATURE = "— Ana, Tech Lead"
/** Verbatim from the spec (ТЗ дашборд, "Ревью Ana"). Added by the code, after the sanitizing, never by the model. */
export const ADVISORY = "These don't block your merge. Tests do."

const ZERO_WIDTH = "​"

/**
 * Outside `code`: brackets become entities, `@name` and `#123` get a zero-width space. Inside `code` (shown literally, no pings, no references)
 * the brackets become look-alikes (an entity would show literally) and nothing else changes.
 */
const defuse = (text: string): string =>
  text
    .split(/(`[^`\n]*`)/)
    .map((part, i) =>
      i % 2 === 1
        ? part.replaceAll("<", "‹").replaceAll(">", "›")
        : part.replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/@(?=\w)/g, `@${ZERO_WIDTH}`).replace(/#(?=\d)/g, `#${ZERO_WIDTH}`),
    )
    .join("")

/**
 * A field of the model, made safe for a comment on GitHub: one line, no images, no links (the text of a link stays), no bare URLs,
 * no HTML, no pings (`@name`) and no references (`#123`). Inline `code` stays.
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
