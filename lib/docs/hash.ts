/**
 * Project screen addressing (RL-15). A document is a tab; the URL hash is `#<tab>` or `#<tab>/<slug>`, where `<slug>` is the
 * GitHub-style slug of a heading of that document. The heading element has the same string as its `id` (`<tab>/<slug>`), so the
 * hash without `#` is also the id to look up with `document.getElementById`.
 */
import { dashboardCopy } from "@/lib/copy"

export const DOC_TABS: ReadonlyArray<string> = dashboardCopy.project.tabs.map((t) => t.value)

export const isDocTab = (value: string): boolean => DOC_TABS.includes(value)

/** Slugs come from github-slugger (lowercase letters, digits, `_`, `-`, other scripts); markup and separators never. */
const SLUG = /^[^\s#/?&=<>"'`\\]+$/u

export type DocsHash = { tab: string; slug: string | null }

/** `api/post-apibookings` (hash without `#`, possibly percent-encoded) -> tab and section; unknown tab or odd section -> null. */
export function parseDocsHash(raw: string): DocsHash | null {
  let hash = raw.startsWith("#") ? raw.slice(1) : raw
  try {
    hash = decodeURIComponent(hash)
  } catch {
    return null
  }
  const cut = hash.indexOf("/")
  const tab = cut === -1 ? hash : hash.slice(0, cut)
  if (!isDocTab(tab)) return null
  if (cut === -1) return { tab, slug: null }
  const slug = hash.slice(cut + 1)
  return SLUG.test(slug) ? { tab, slug } : { tab, slug: null }
}

/** Hash (without `#`) of a section; also the id of its heading. */
export const sectionId = (tab: string, slug: string): string => `${tab}/${slug}`

/** Only the characters that github-slugger can produce for a link target are kept; anything else -> null. */
export const isSlug = (slug: string): boolean => SLUG.test(slug)
