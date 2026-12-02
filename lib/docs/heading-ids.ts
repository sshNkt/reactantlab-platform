import GithubSlugger from "github-slugger"
import { sectionId } from "./hash"

/** The part of a hast node this plugin touches (structural, so no extra type package is needed). */
type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

const HEADING = /^h[1-6]$/

const textOf = (node: HastNode): string => (node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join(""))

/**
 * rehype plugin: every heading gets the id `<tab>/<github-slug>`. The slugger is created per file (per call), so repeated headings
 * get `-1`, `-2` like on GitHub and the numbering never leaks between documents. Document order, depth first.
 */
export function rehypeHeadingIds(options: { tab: string }) {
  return (tree: HastNode) => {
    const slugger = new GithubSlugger()
    const walk = (node: HastNode) => {
      if (node.type === "element" && node.tagName && HEADING.test(node.tagName)) {
        const slug = slugger.slug(textOf(node))
        if (slug !== "") node.properties = { ...node.properties, id: sectionId(options.tab, slug) }
      }
      node.children?.forEach(walk)
    }
    walk(tree)
  }
}
