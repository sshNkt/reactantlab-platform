/**
 * Where a link inside a docs file goes (RL-15). Pure; the markdown renderer only applies the result.
 *  - `tab`: another docs file (or a section of this one) -> the Project screen, hash `<tab>` or `<tab>/<slug>`;
 *  - `repo`: any other relative path -> the file in the student's repository (needs the repository, else plain text);
 *  - `external`: http(s) -> a new tab;
 *  - `text`: everything else (`..`, `//host`, `javascript:`, `data:`, empty) is shown as text, never as a link.
 */
import { isDocTab, isSlug, sectionId } from "./hash"

export type DocLink =
  | { kind: "tab"; hash: string }
  | { kind: "repo"; href: string }
  | { kind: "external"; href: string }
  | { kind: "text" }

const TEXT: DocLink = { kind: "text" }
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/
const REPO_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
const DOC_FILE = /^(?:docs\/)?([a-z0-9-]+)\.md$/

/** `href` as written in the markdown; `currentTab` is the file the link is in; `repoUrl` = https://github.com/<owner>/<repo> or null. */
export function resolveDocLink(href: string | undefined, currentTab: string, repoUrl: string | null): DocLink {
  if (!href || href !== href.trim()) return TEXT
  if (href.startsWith("#")) {
    const slug = href.slice(1)
    return isSlug(slug) ? { kind: "tab", hash: sectionId(currentTab, slug) } : TEXT
  }
  if (href.startsWith("//") || href.includes("\\")) return TEXT
  if (SCHEME.test(href)) {
    if (!/^https?:\/\//i.test(href)) return TEXT
    try {
      const url = new URL(href)
      return url.hostname ? { kind: "external", href } : TEXT
    } catch {
      return TEXT
    }
  }
  if (href.startsWith("/")) return TEXT

  const hashAt = href.indexOf("#")
  const rest = hashAt === -1 ? href : href.slice(0, hashAt)
  const frag = hashAt === -1 ? "" : href.slice(hashAt + 1)
  if (rest.includes("?")) return TEXT
  const path = rest.replace(/^(?:\.\/)+/, "")
  if (!REPO_PATH.test(path) || path.split("/").some((p) => p === "." || p === "..")) return TEXT
  const slug = frag !== "" && isSlug(frag) ? frag : null

  const doc = DOC_FILE.exec(path)
  if (doc && isDocTab(doc[1])) return { kind: "tab", hash: slug ? sectionId(doc[1], slug) : doc[1] }
  if (!repoUrl) return TEXT
  // Paths in docs are relative to the `docs/` folder.
  const full = path.startsWith("docs/") ? path : `docs/${path}`
  return { kind: "repo", href: `${repoUrl}/blob/main/${full}${slug ? `#${slug}` : ""}` }
}
