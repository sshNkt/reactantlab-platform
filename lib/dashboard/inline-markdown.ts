/**
 * Minimal inline markdown for ticket texts: `code` and [label](url). Pure, no HTML: the result is a list of tokens that the
 * component turns into React nodes (never innerHTML). Anything else is plain text; an unclosed backtick or bracket is literal.
 */
import { isDocTab, sectionId } from "@/lib/docs/hash"

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; label: ReadonlyArray<InlineToken> }

const push = (out: InlineToken[], token: InlineToken) => {
  const last = out[out.length - 1]
  if (token.kind === "text" && last?.kind === "text") out[out.length - 1] = { kind: "text", text: last.text + token.text }
  else if (token.kind !== "text" || token.text !== "") out.push(token)
}

/** Index of the `]` that closes the label starting after `start` (backtick spans are skipped), or -1. */
function labelEnd(src: string, start: number): number {
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === "`") {
      const close = src.indexOf("`", i + 1)
      if (close === -1) return -1
      i = close
    } else if (c === "]") return i
    else if (c === "[") return -1
  }
  return -1
}

function parse(src: string, allowLinks: boolean): InlineToken[] {
  const out: InlineToken[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "`") {
      const close = src.indexOf("`", i + 1)
      if (close > i + 1) {
        push(out, { kind: "code", text: src.slice(i + 1, close) })
        i = close + 1
        continue
      }
    } else if (c === "[" && allowLinks) {
      const end = labelEnd(src, i + 1)
      if (end > i + 1 && src[end + 1] === "(") {
        const close = src.indexOf(")", end + 2)
        const href = close === -1 ? "" : src.slice(end + 2, close)
        if (href !== "" && !/\s/.test(href)) {
          push(out, { kind: "link", href, label: parse(src.slice(i + 1, end), false) })
          i = close + 1
          continue
        }
      }
    }
    push(out, { kind: "text", text: c })
    i++
  }
  return out
}

export function parseInline(src: string): InlineToken[] {
  return parse(src, true)
}

/** Only these links are followed: a Markdown file of the student's `docs/` folder with an optional anchor. */
const DOCS_LINK = /^(docs\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.md)(#[A-Za-z0-9_-]+)?$/

/** `docs/api.md#errors` -> true. External URLs, other folders, `..`, and anything with odd characters -> false. */
export const isDocsHref = (href: string): boolean => DOCS_LINK.test(href)

/** Link to the file in the student's repository (`repoUrl` = https://github.com/<owner>/<repo>), or null. */
export function docsBlobUrl(href: string, repoUrl: string | null): string | null {
  const m = DOCS_LINK.exec(href)
  return m && repoUrl ? `${repoUrl}/blob/main/${m[1]}${m[2] ?? ""}` : null
}

/** Docs are shown on the Project screen: `docs/api.md#errors` -> `/app/project#api/errors`; a file that is not one of the five docs -> null. */
export function docsTabHref(href: string): string | null {
  const m = DOCS_LINK.exec(href)
  const file = m ? /^docs\/([a-z0-9-]+)\.md$/.exec(m[1]) : null
  if (!m || !file || !isDocTab(file[1])) return null
  const slug = m[2]?.slice(1)
  return `/app/project#${slug ? sectionId(file[1], slug) : file[1]}`
}
