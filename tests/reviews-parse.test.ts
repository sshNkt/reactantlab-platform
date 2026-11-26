import { afterEach, describe, expect, it, vi } from "vitest"
import { addedLines } from "@/lib/reviews/diff"
import { leaksReference, referenceFragments } from "@/lib/reviews/leak"
import { clip, parseReview, parseReviewResult, type ParseContext } from "@/lib/reviews/parse"
import { answer, diffFixture, RUBRICS_GOOD, ticketFixture } from "./stubs/review-fixtures"

afterEach(() => vi.restoreAllMocks())

const ctx: ParseContext = { reviewNotes: null, addedLines: "" }
const warn = () => vi.spyOn(console, "warn").mockImplementation(() => undefined)
const withLevel = (key: keyof typeof RUBRICS_GOOD, level: string, note = "A note.") => ({ ...RUBRICS_GOOD, [key]: { level, note } })

describe("parseReview: the shape", () => {
  it("reads a valid answer", () => {
    const out = parseReview(answer({ remarks: [{ rubric: "structure", text: "Move it." }] }), ctx)
    expect(out).toMatchObject({ summary: expect.stringContaining("shared query"), remarks: [{ rubric: "structure", text: "Move it." }] })
    expect(Object.keys(out!.rubrics)).toEqual(["edge_cases", "structure", "readability", "robustness", "fits_codebase"])
  })

  it("strips a code fence and text around the object", () => {
    expect(parseReview("```json\n" + answer() + "\n```", ctx)).not.toBeNull()
    expect(parseReview("Here is my review: " + answer() + " Hope it helps!", ctx)).not.toBeNull()
  })

  it.each([
    ["no object", "I could not review this.", "no_json"],
    ["broken JSON", '{"summary": "x", "remarks": [', "bad_json"],
    ["a rubric is missing", answer({ rubrics: { edge_cases: RUBRICS_GOOD.edge_cases } }), "missing_rubric"],
    ["rubrics is not an object", answer({ rubrics: "good" }), "missing_rubric"],
    ["an unknown level", answer({ rubrics: withLevel("structure", "excellent") }), "bad_level"],
    ["an empty summary", answer({ summary: "   " }), "empty_summary"],
    ["no summary", JSON.stringify({ remarks: [], rubrics: RUBRICS_GOOD }), "empty_summary"],
  ])("%s -> null with the code %s", (_name, text, reason) => {
    const w = warn()
    expect(parseReview(text, ctx)).toBeNull()
    expect(parseReviewResult(text, ctx)).toEqual({ ok: false, reason })
    expect(w).toHaveBeenCalledWith(`[reviews] parse_failed reason=${reason}`)
  })

  it("never logs any text of the answer", () => {
    const w = warn()
    parseReview('{"summary": "SECRET-TEXT", "rubrics": 5}', ctx)
    expect(JSON.stringify(w.mock.calls)).not.toContain("SECRET-TEXT")
  })

  it("ignores extra keys such as verdict and approve", () => {
    const out = parseReview(answer({ verdict: "approve", approve: true, score: 10 }), ctx)
    expect(out).not.toBeNull()
    expect(Object.keys(out!).sort()).toEqual(["remarks", "rubrics", "summary"])
  })
})

describe("parseReview: limits", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ")

  it("cuts summary, note and remark at a word boundary and collapses whitespace", () => {
    const out = parseReview(
      answer({ summary: `  ${words(100)}\n\nend `, remarks: [{ rubric: "structure", text: words(100) }], rubrics: withLevel("structure", "good", words(100)) }),
      ctx,
    )!
    expect(out.summary.length).toBeLessThanOrEqual(300)
    expect(out.summary.endsWith("…")).toBe(true)
    expect(out.summary).not.toContain("\n")
    expect(out.remarks[0].text.length).toBeLessThanOrEqual(200)
    expect(out.rubrics.structure.note.length).toBeLessThanOrEqual(160)
    for (const [text, max] of [[out.summary, 300], [out.remarks[0].text, 200], [out.rubrics.structure.note, 160]] as const) {
      const body = text.slice(0, -1)
      expect(words(100)).toContain(body)
      expect(words(100)[body.length]).toBe(" ")
      expect(text.length).toBeLessThanOrEqual(max)
    }
  })

  it("keeps a short text as it is", () => {
    expect(clip("Short   text.", 300)).toBe("Short text.")
  })

  it("keeps the first 3 remarks and drops remarks with an unknown rubric or an empty text", () => {
    const remarks = [
      { rubric: "nope", text: "x" },
      { rubric: "structure", text: "  " },
      { rubric: "structure", text: "one" },
      { rubric: "readability", text: "two" },
      { rubric: "robustness", text: "three" },
      { rubric: "edge_cases", text: "four" },
    ]
    expect(parseReview(answer({ remarks }), ctx)!.remarks.map((r) => r.text)).toEqual(["one", "two", "three"])
  })
})

describe("parseReview: needs_attention always has a remark", () => {
  it("adds the note as a remark when there is room", () => {
    const w = warn()
    const out = parseReview(answer({ rubrics: withLevel("edge_cases", "needs_attention", "Check an empty list.") }), ctx)!
    expect(out.rubrics.edge_cases.level).toBe("needs_attention")
    expect(out.remarks).toEqual([{ rubric: "edge_cases", text: "Check an empty list." }])
    expect(w).toHaveBeenCalledWith("[reviews] remark_added")
  })

  it("keeps the remark that is already there", () => {
    const out = parseReview(answer({ remarks: [{ rubric: "edge_cases", text: "Handle an empty list." }], rubrics: withLevel("edge_cases", "needs_attention") }), ctx)!
    expect(out.remarks).toHaveLength(1)
    expect(out.rubrics.edge_cases.level).toBe("needs_attention")
  })

  it("downgrades to could_improve when there are already 3 remarks of other rubrics", () => {
    const w = warn()
    const remarks = [
      { rubric: "structure", text: "a" },
      { rubric: "readability", text: "b" },
      { rubric: "robustness", text: "c" },
    ]
    const out = parseReview(answer({ remarks, rubrics: withLevel("edge_cases", "needs_attention") }), ctx)!
    expect(out.remarks).toHaveLength(3)
    expect(out.rubrics.edge_cases.level).toBe("could_improve")
    expect(w).toHaveBeenCalledWith("[reviews] downgraded")
  })

  it("downgrades when the note is empty", () => {
    warn()
    expect(parseReview(answer({ rubrics: withLevel("edge_cases", "needs_attention", "") }), ctx)!.rubrics.edge_cases.level).toBe("could_improve")
  })
})

describe("the reference solution does not leak", () => {
  const notes = ticketFixture().reviewNotes
  const reference = ".where(eq(services.isActive, true))"
  const leakCtx = (diff = ""): ParseContext => ({ reviewNotes: notes, addedLines: addedLines(diff) })

  it("takes code fragments of the notes (inline and fenced), collapsed, from 20 characters", () => {
    const fragments = referenceFragments(notes)
    expect(fragments).toContain("where(eq(services.isActive,true))")
    expect("where(eq(services.isActive,true))".length).toBeGreaterThanOrEqual(20)
    expect("where(eq(services.isActive,true))".length).toBeLessThan(40)
    expect(fragments).not.toContain("lib/services.ts")
    expect(referenceFragments("```ts\nconst  a =\n  1234567890123456789\n```")).toEqual(["consta=1234567890123456789"])
    expect(referenceFragments(null)).toEqual([])
  })

  it("a fragment of 20-39 characters leaks as a whole, not in part", () => {
    expect(parseReview(answer({ summary: `Try ${reference} there.` }), leakCtx())).toBeNull()
    expect(parseReview(answer({ summary: "Try eq(services.isActive, true) there." }), leakCtx())).not.toBeNull()
  })

  it("is found with or without the leading dot and with any spacing", () => {
    for (const written of [".where(eq(services.isActive,true))", "where(eq(services.isActive, true))", "where( eq(services.isActive,  true) )"]) {
      expect(parseReview(answer({ summary: `Try ${written} there.` }), leakCtx())).toBeNull()
    }
  })

  it("is found in a remark and in a rubric note, whitespace does not matter", () => {
    expect(parseReview(answer({ remarks: [{ rubric: "structure", text: "Use .where(eq(services.isActive,   true))" }] }), leakCtx())).toBeNull()
    expect(parseReview(answer({ rubrics: withLevel("structure", "good", `Like ${reference}`) }), leakCtx())).toBeNull()
  })

  it("a fragment of 40+ characters leaks by any common stretch of 40", () => {
    const long = "const rows = await db.select().from(services).where(eq(services.isActive, true)).limit(10)"
    const notes40 = `Reference: \`${long}\`.`
    const squashed = long.replace(/\s+/g, "")
    const stretch = squashed.slice(10, 50)
    expect(stretch).toHaveLength(40)
    expect(leaksReference([`Please write ${stretch} somewhere`], notes40, "")).toBe(true)
    expect(leaksReference([`Please write ${squashed.slice(10, 49)} somewhere`], notes40, "")).toBe(false)
  })

  it("a fenced block of the notes counts", () => {
    const fenced = "Reference:\n```ts\nexport const activeServices = () => db.select().from(services).where(eq(services.isActive, true))\n```"
    expect(leaksReference(["use db.select().from(services).where(eq(services.isActive, true)) here"], fenced, "")).toBe(true)
  })

  it("is not a leak when the student wrote the same code in the added lines", () => {
    const good = diffFixture("01-good")
    expect(parseReview(answer({ summary: `Good: ${reference} does the job.` }), leakCtx(good))).not.toBeNull()
    const long = "const rows = await db.select().from(services).where(eq(services.isActive, true)).limit(10)"
    expect(leaksReference([long], `\`${long}\``, long)).toBe(false)
  })

  it("returns reference_leak as the reason", () => {
    warn()
    expect(parseReviewResult(answer({ summary: `Use ${reference}` }), leakCtx())).toEqual({ ok: false, reason: "reference_leak" })
  })
})
