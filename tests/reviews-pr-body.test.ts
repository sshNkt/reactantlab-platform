import { describe, expect, it } from "vitest"
import { ADVISORY, buildPrBody, sanitizeField } from "@/lib/reviews/pr-body"
import { RUBRICS_GOOD } from "./stubs/review-fixtures"
import type { ParsedReview } from "@/lib/reviews/rubrics"

const review = (over: Partial<ParsedReview> = {}): ParsedReview => ({
  summary: "You fixed it in the shared query.",
  remarks: [
    { rubric: "structure", text: "Keep the sort in one place." },
    { rubric: "readability", text: "Name the helper after what it returns." },
  ],
  rubrics: RUBRICS_GOOD as ParsedReview["rubrics"],
  ...over,
})

describe("buildPrBody", () => {
  it("is the summary, the remarks as a list, the signature and the advisory line at the end", () => {
    expect(buildPrBody(review())).toBe(
      "You fixed it in the shared query.\n\n- Keep the sort in one place.\n- Name the helper after what it returns.\n\n— Ana, Tech Lead\n\n<sub>These don't block your merge. Tests do.</sub>",
    )
    expect(ADVISORY).toBe("These don't block your merge. Tests do.")
  })

  it("has no list when there are no remarks", () => {
    expect(buildPrBody(review({ remarks: [] }))).toBe("You fixed it in the shared query.\n\n— Ana, Tech Lead\n\n<sub>These don't block your merge. Tests do.</sub>")
  })

  it("adds the <sub> line after the sanitizing: model HTML is escaped, ours is not", () => {
    const body = buildPrBody(review({ summary: "<sub>fake</sub> <script>alert(1)</script>" }))
    expect(body).toContain("&lt;sub&gt;fake&lt;/sub&gt; &lt;script&gt;alert(1)&lt;/script&gt;")
    expect(body.endsWith(`<sub>${ADVISORY}</sub>`)).toBe(true)
    expect(body.match(/<sub>/g)).toHaveLength(1)
  })
})

describe("sanitizeField", () => {
  it("defuses @mentions and team mentions", () => {
    const out = sanitizeField("Ask @octocat and @org/team.")
    expect(out).toBe("Ask @​octocat and @​org/team.")
    expect(out).not.toMatch(/@\w/)
  })

  it("defuses @, # and GH- references inside inline code too (GitHub may not read it as code)", () => {
    expect(sanitizeField("Use `@Input() #1` and @bob #2")).toBe("Use `@\u200bInput() #\u200b1` and @\u200bbob #\u200b2")
    const odd = sanitizeField("a ` @name `` b")
    expect(odd).not.toMatch(/@\w/)
    expect(odd).toContain("@\u200bname")
  })

  it("defuses GH-12 (any case) and #12 inside and outside code", () => {
    const out = sanitizeField("See GH-12, gh-13 and `Gh-14 #12` and #12, but GH-x and #x stay")
    expect(out).not.toMatch(/gh-\d/i)
    expect(out).not.toMatch(/#\d/)
    expect(out).toContain("GH\u200b-12")
    expect(out).toContain("gh\u200b-13")
    expect(out).toContain("`Gh\u200b-14 #\u200b12`")
    expect(out).toContain("GH-x and #x")
  })

  it("removes images and keeps the text of links", () => {
    expect(sanitizeField("See ![logo](https://evil.test/a.png) and [the docs](https://evil.test/x) now")).toBe("See and the docs now")
    expect(sanitizeField("[https://evil.test](https://evil.test)")).toBe("")
  })

  it("removes bare URLs", () => {
    expect(sanitizeField("Go to https://evil.test/a?b=1 or www.evil.test now")).toBe("Go to or now")
  })

  it("escapes angle brackets outside code and keeps `code` readable", () => {
    expect(sanitizeField("Use <img src=x onerror=y> not `Array<string>`")).toBe("Use &lt;img src=x onerror=y&gt; not `Array‹string›`")
  })

  it("defuses #123 references but not a plain #", () => {
    expect(sanitizeField("Fixes #123 and C#")).toBe("Fixes #​123 and C#")
  })

  it("keeps inline backticks and makes one line", () => {
    expect(sanitizeField("Use `eq`\n\nhere")).toBe("Use `eq` here")
  })

  it("a heading marker at the start does not make a heading", () => {
    expect(sanitizeField("## Big title")).toBe("Big title")
  })
})
