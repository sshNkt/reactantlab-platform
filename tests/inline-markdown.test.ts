import { describe, expect, it } from "vitest"
import { docsBlobUrl, isDocsHref, parseInline } from "@/lib/dashboard/inline-markdown"

const REPO = "https://github.com/acme/slotly-octo-cat"

describe("parseInline", () => {
  it("empty string -> no tokens", () => expect(parseInline("")).toEqual([]))
  it("plain text", () => expect(parseInline("hello")).toEqual([{ kind: "text", text: "hello" }]))
  it("code span", () => {
    expect(parseInline("Use `GET /api/services` now")).toEqual([
      { kind: "text", text: "Use " },
      { kind: "code", text: "GET /api/services" },
      { kind: "text", text: " now" },
    ])
  })
  it("unclosed backtick is literal", () => expect(parseInline("a ` b")).toEqual([{ kind: "text", text: "a ` b" }]))
  it("empty backticks are literal", () => expect(parseInline("a `` b")).toEqual([{ kind: "text", text: "a `` b" }]))
  it("link with text label", () => {
    expect(parseInline("see [Screens › Services](docs/screens.md#services).")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", href: "docs/screens.md#services", label: [{ kind: "text", text: "Screens › Services" }] },
      { kind: "text", text: "." },
    ])
  })
  it("code inside a link label", () => {
    expect(parseInline("[`x` y](docs/api.md)")).toEqual([
      { kind: "link", href: "docs/api.md", label: [{ kind: "code", text: "x" }, { kind: "text", text: " y" }] },
    ])
  })
  it("brackets inside code do not end the label", () => {
    expect(parseInline("[a `]` b](docs/api.md)")).toEqual([
      { kind: "link", href: "docs/api.md", label: [{ kind: "text", text: "a " }, { kind: "code", text: "]" }, { kind: "text", text: " b" }] },
    ])
  })
  it("braces and brackets in plain text stay text", () => {
    expect(parseInline("GET /api/services/{id} [not a link] (parens)")).toEqual([{ kind: "text", text: "GET /api/services/{id} [not a link] (parens)" }])
  })
  it("unclosed link is literal", () => {
    expect(parseInline("[a](docs/x.md")).toEqual([{ kind: "text", text: "[a](docs/x.md" }])
    expect(parseInline("[a(docs/x.md)")).toEqual([{ kind: "text", text: "[a(docs/x.md)" }])
  })
  it("never produces HTML: markup stays text", () => {
    expect(parseInline("<b>x</b>")).toEqual([{ kind: "text", text: "<b>x</b>" }])
  })
})

describe("docs links", () => {
  it("accepts docs files with an anchor", () => {
    expect(isDocsHref("docs/api.md#get-apiservicesidspecialists")).toBe(true)
    expect(isDocsHref("docs/data-model.md#working_hours")).toBe(true)
    expect(docsBlobUrl("docs/screens.md#services", REPO)).toBe(`${REPO}/blob/main/docs/screens.md#services`)
    expect(docsBlobUrl("docs/api.md", REPO)).toBe(`${REPO}/blob/main/docs/api.md`)
  })
  it("rejects everything else", () => {
    for (const href of ["https://evil.example/docs/a.md", "javascript:alert(1)", "docs/../secret.md", "/docs/api.md", "docs/api.md#a b", "docs/api.txt", "src/x.md", "docs/api.md#x?y"]) {
      expect(isDocsHref(href)).toBe(false)
      expect(docsBlobUrl(href, REPO)).toBeNull()
    }
  })
  it("no repository -> no URL", () => expect(docsBlobUrl("docs/api.md", null)).toBeNull())
})
