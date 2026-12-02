import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { DocsMarkdown } from "@/components/dashboard/project/docs-markdown"
import { InlineText } from "@/components/dashboard/shared/inline-text"
import { dashboardCopy } from "@/lib/copy"
import { docsTabHref, parseInline } from "@/lib/dashboard/inline-markdown"
import { DOC_TABS, parseDocsHash } from "@/lib/docs/hash"
import { resolveDocLink } from "@/lib/docs/links"

const REPO = "https://github.com/acme/slotly-x"
const render = (markdown: string, tab = "api", repoUrl: string | null = REPO) =>
  renderToStaticMarkup(createElement(DocsMarkdown, { markdown, tab, repoUrl }))
const read = (name: string) => readFileSync(join(process.cwd(), "content/slotly/docs", `${name}.md`), "utf8")
const idsOf = (html: string) => [...html.matchAll(/<h[1-6][^>]* id="([^"]+)"/g)].map((m) => m[1])

describe("docs markdown rendering", () => {
  it("raw HTML is not rendered", () => {
    const out = render('<script>alert(1)</script>\n\n<div onclick="x()">hi</div>\n\ntext')
    expect(out).not.toContain("<script")
    expect(out).not.toContain("onclick")
    expect(out).toContain("text")
  })
  it("images are not rendered (alt text only)", () => {
    const out = render("![the alt](https://example.com/a.png) and ![](x.png)")
    expect(out).not.toContain("<img")
    expect(out).toContain("the alt")
  })
  it("dangerous and escaping links never become an href", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "//evil.example/x", "../secret.md", "../../x", "/etc/passwd", "ftp://x/y", "mailto:a@b.c"]) {
      const out = render(`[label](${href})`)
      expect(out, href).not.toContain("<a")
      expect(out, href).toContain("label")
    }
  })
  it("external links open in a new tab with noopener", () => {
    const out = render("[Better Auth](https://www.better-auth.com/docs)")
    expect(out).toContain('href="https://www.better-auth.com/docs"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('rel="noopener noreferrer"')
  })
  it("links to other docs files lead to the tabs", () => {
    const out = render("[a](screens.md#book-a-service) [b](api.md) [c](#errors)", "api")
    expect(out).toContain('href="#screens/book-a-service"')
    expect(out).toContain('href="#api"')
    expect(out).toContain('href="#api/errors"')
    expect(out).not.toContain("_blank")
  })
  it("other relative paths go to the repository, or stay text without one", () => {
    expect(render("[f](contracts/grade-report.md#x)")).toContain(`href="${REPO}/blob/main/docs/contracts/grade-report.md#x"`)
    expect(render("[f](contracts/grade-report.md)", "api", null)).not.toContain("<a")
  })
  it("the page keeps its own h1: headings of a doc start at h2", () => {
    const out = render("# A\n\n## B\n\n###### F")
    expect(out).not.toContain("<h1")
    expect(out).toContain('<h2 id="api/a"')
    expect(out).toContain('<h3 id="api/b"')
    expect(render(read("api"))).not.toContain("<h1")
  })
  it("a GFM table is rendered in a scrollable wrapper", () => {
    const out = render("| a | b |\n| --- | --- |\n| 1 | 2 |")
    expect(out).toContain("<table")
    expect(out).toContain("<th")
    expect(out).toContain("overflow-x-auto")
  })
  it("headings get GitHub-style ids with the tab prefix; repeats are numbered per file", () => {
    const md = "# API\n\n### `POST /api/bookings`\n\n## Errors\n\n## Errors\n"
    expect(idsOf(render(md, "api"))).toEqual(["api/api", "api/post-apibookings", "api/errors", "api/errors-1"])
    expect(idsOf(render("## Errors", "screens"))).toEqual(["screens/errors"])
  })
  it("styles use tokens only (no raw colors or pixel values)", () => {
    expect(render(read("api"))).not.toMatch(/#[0-9a-f]{3,8}\b(?!\/)|\[\d+px\]|rgb\(/i)
  })
})

describe("all docs render and every inner docs link has a target heading", () => {
  const ids = new Set<string>()
  for (const tab of DOC_TABS) for (const id of idsOf(render(read(tab), tab))) ids.add(id)
  it("headings are found in every file", () => {
    for (const tab of DOC_TABS) expect([...ids].some((id) => id.startsWith(`${tab}/`)), tab).toBe(true)
  })
  it("links inside the docs point at existing sections", () => {
    for (const tab of DOC_TABS) {
      for (const m of read(tab).matchAll(/\]\(([^)\s]+)\)/g)) {
        const link = resolveDocLink(m[1], tab, REPO)
        if (link.kind === "tab" && link.hash.includes("/")) expect(ids.has(link.hash), `${tab}: ${m[1]}`).toBe(true)
      }
    }
  })
})

describe("docs links of ticket texts", () => {
  const dir = join(process.cwd(), "supabase/migrations")
  const links = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .flatMap((f) => [...readFileSync(join(dir, f), "utf8").matchAll(/\]\((docs\/[^)\s]+)\)/g)].map((m) => ({ file: f, href: m[1] })))
  const ids = new Set(DOC_TABS.flatMap((tab) => idsOf(render(read(tab), tab))))

  it("the texts have docs links", () => expect(links.length).toBeGreaterThan(5))
  it("every link leads to an existing heading of the copy", () => {
    for (const { file, href } of links) {
      const tab = docsTabHref(href)
      expect(tab, `${file}: ${href}`).not.toBeNull()
      const hash = tab!.slice("/app/project#".length)
      expect(parseDocsHash(hash)?.slug, `${file}: ${href}`).not.toBeNull()
      expect(ids.has(hash), `${file}: ${href}`).toBe(true)
    }
  })
  it("the ticket text link is internal; the repository link sits next to it", () => {
    const text = "Spec: [API › Errors](docs/api.md#errors)."
    const out = renderToStaticMarkup(createElement(InlineText, { text, repoUrl: REPO }))
    expect(out).toContain('href="/app/project#api/errors"')
    expect(out).toContain(`href="${REPO}/blob/main/docs/api.md#errors"`)
    expect(out).toContain(`aria-label="${dashboardCopy.project.openInRepo}"`)
    expect(out.match(/target="_blank"/g)).toHaveLength(1)
    const linkId = /<a[^>]* id="([^"]+)"[^>]*href="\/app\/project/.exec(out)?.[1]
    expect(linkId).toBeTruthy()
    expect(out).toContain(`aria-describedby="${linkId}"`)
    const noRepo = renderToStaticMarkup(createElement(InlineText, { text, repoUrl: null }))
    expect(noRepo).toContain('href="/app/project#api/errors"')
    expect(noRepo).not.toContain("_blank")
  })
  it("docsTabHref: only the five files", () => {
    expect(docsTabHref("docs/api.md")).toBe("/app/project#api")
    expect(docsTabHref("docs/contracts/grade-report.md")).toBeNull()
    expect(docsTabHref("https://x.y")).toBeNull()
    expect(parseInline("[x](docs/api.md)")).toHaveLength(1)
  })
})

describe("parseDocsHash", () => {
  it("tab and section", () => {
    expect(parseDocsHash("api")).toEqual({ tab: "api", slug: null })
    expect(parseDocsHash("#api/post-apibookings")).toEqual({ tab: "api", slug: "post-apibookings" })
    expect(parseDocsHash("data-model/availability-rules")).toEqual({ tab: "data-model", slug: "availability-rules" })
  })
  it("unknown tab, empty or broken hash -> null; odd section -> tab only", () => {
    expect(parseDocsHash("")).toBeNull()
    expect(parseDocsHash("nope/x")).toBeNull()
    expect(parseDocsHash("%E0%A4%A")).toBeNull()
    expect(parseDocsHash("api/")).toEqual({ tab: "api", slug: null })
    expect(parseDocsHash("api/a/b")).toEqual({ tab: "api", slug: null })
    expect(parseDocsHash("api/<x>")).toEqual({ tab: "api", slug: null })
  })
})
