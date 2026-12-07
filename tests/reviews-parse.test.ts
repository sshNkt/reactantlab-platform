import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { filterLockfiles } from "@/lib/reviews/diff"
import { leaksReference, referenceFragments } from "@/lib/reviews/leak"
import { clip, clipRemark, parseReview, parseReviewResult, REMARK_MAX, type ParseContext } from "@/lib/reviews/parse"
import { notesFromSql } from "./fixtures/review-eval/notes-reader.mjs"
import { ticketRows } from "./fixtures/review-eval/ticket-rows.mjs"
import { answer, diffFixture, RUBRICS_GOOD, ticketFixture } from "./stubs/review-fixtures"

afterEach(() => vi.restoreAllMocks())

const ctx: ParseContext = { reviewNotes: null, diff: "", previous: false }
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
    expect(out.remarks[0].text.length).toBeLessThanOrEqual(320)
    expect(out.rubrics.structure.note.length).toBeLessThanOrEqual(160)
    for (const [text, max] of [[out.summary, 300], [out.remarks[0].text, 320], [out.rubrics.structure.note, 160]] as const) {
      const body = text.slice(0, -1)
      expect(words(100)).toContain(body)
      expect(words(100)[body.length]).toBe(" ")
      expect(text.length).toBeLessThanOrEqual(max)
    }
  })

  describe("remark limit: 320 characters, cut at the end of a sentence", () => {
    const sentence = (n: number) => `${"a".repeat(n - 1)}.`
    it("keeps a remark of exactly 320 characters; 321 is cut", () => {
      const exact = `${sentence(100)} ${sentence(219)}`
      expect(exact).toHaveLength(320)
      expect(clipRemark(exact, REMARK_MAX)).toBe(exact)
      const over = `${sentence(200)} ${sentence(120)}`
      expect(over).toHaveLength(321)
      expect(clipRemark(over, REMARK_MAX)).toBe(sentence(200))
    })
    it("cuts at the last whole sentence that fits, without an ellipsis", () => {
      const text = `${sentence(150)} ${sentence(150)} ${sentence(150)}`
      const out = clipRemark(text, REMARK_MAX)
      expect(out).toBe(`${sentence(150)} ${sentence(150)}`)
      expect(out.length).toBeLessThanOrEqual(REMARK_MAX)
      expect(out.endsWith("…")).toBe(false)
    })
    it("a question or an exclamation also ends a sentence; e.g. does not", () => {
      expect(clipRemark(`${"b".repeat(190)}? ${"b".repeat(400)}`, REMARK_MAX)).toBe(`${"b".repeat(190)}?`)
      expect(clipRemark(`${"b".repeat(190)}! ${"b".repeat(400)}`, REMARK_MAX)).toBe(`${"b".repeat(190)}!`)
      for (const abbr of ["e.g.", "E.g.", "i.e.", "I.E."]) {
        const out = clipRemark(`${"c ".repeat(100)}use ${abbr} ${"d ".repeat(100)}`, REMARK_MAX)
        expect(out.endsWith("…")).toBe(true)
        expect(out.endsWith(abbr)).toBe(false)
      }
    })
    it("a closing quote or bracket after the full stop stays in the text", () => {
      for (const close of ['"', ")", "'", "\u201D", "\u2019"]) {
        const first = `${"a".repeat(190)}.${close}`
        const out = clipRemark(`${first} ${"b".repeat(300)}`, REMARK_MAX)
        expect(out).toBe(first)
      }
    })
    it("a last whole sentence shorter than half of the limit falls back to a word cut", () => {
      const out = clipRemark(`Short one. ${words(100)}`, REMARK_MAX)
      expect(out.endsWith("…")).toBe(true)
      expect(out.length).toBeGreaterThan(REMARK_MAX / 2)
      expect(clipRemark(`${sentence(REMARK_MAX / 2)} ${words(100)}`, REMARK_MAX)).toBe(sentence(REMARK_MAX / 2))
    })
    it("one long sentence without a full stop falls back to a word boundary with an ellipsis", () => {
      const out = clipRemark(words(100), REMARK_MAX)
      expect(out.endsWith("…")).toBe(true)
      expect(out.length).toBeLessThanOrEqual(REMARK_MAX)
      expect(words(100)[out.length - 1]).toBe(" ")
    })
    it.each([".", "!", "?"])("time stays linear on a very long run of %s", (mark) => {
      const long = `${"a".repeat(10)}${mark.repeat(60_000)}x`
      const started = Date.now()
      clipRemark(long, REMARK_MAX)
      expect(Date.now() - started).toBeLessThan(1000)
    })
    it("parseReview applies it to the remarks only", () => {
      const text = `${sentence(150)} ${sentence(150)} ${sentence(150)}`
      const out = parseReview(answer({ remarks: [{ rubric: "structure", text }] }), ctx)!
      expect(out.remarks[0].text).toBe(`${sentence(150)} ${sentence(150)}`)
    })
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

describe("parseReview: needs_attention is the prompt's rule, not enforced here", () => {
  it("keeps the level and adds no remark", () => {
    const w = warn()
    const out = parseReview(answer({ rubrics: withLevel("edge_cases", "needs_attention", "Check an empty list.") }), ctx)!
    expect(out.rubrics.edge_cases.level).toBe("needs_attention")
    expect(out.remarks).toEqual([])
    expect(w).not.toHaveBeenCalled()
  })
})

describe("the reference solution does not leak", () => {
  const notes = ticketFixture().reviewNotes
  const core = "Use eq(services.isActive, true) in the query."
  const leakCtx = (diffName: string): ParseContext => ({ reviewNotes: notes, diff: diffFixture(diffName), previous: false })
  const run = (text: string, diffName: string) => parseReview(answer({ summary: text }), leakCtx(diffName))

  it("takes code fragments of the notes (inline and fenced), normalized, from 15 characters, without commands", () => {
    const fragments = referenceFragments(notes)
    expect(fragments).toContain("where(eq(services.isactive,true))")
    expect(fragments).toContain("name!==keratintreatment")
    expect(fragments.some((f) => f.includes("npm"))).toBe(false)
    expect(referenceFragments("```ts\nconst  a =\n  1234567890123456789\n```")).toEqual(["consta=1234567890123456789"])
    expect(referenceFragments("`npx vitest run --ticket X` and `git checkout -b slot-101-services`")).toEqual([])
    expect(referenceFragments(null)).toEqual([])
  })

  it("the core of the reference written ready, for a weak solution, is a leak", () => {
    warn()
    expect(parseReviewResult(answer({ summary: core }), leakCtx("07-weak-filter-in-route"))).toEqual({ ok: false, reason: "reference_leak" })
    expect(run(core, "02-filter-on-page")).toBeNull()
  })

  it("is found with or without the leading dot and with any spacing, in a remark and in a note too", () => {
    warn()
    for (const written of [".where(eq(services.isActive,true))", "where(eq(services.isActive, true))", "where( eq(services.isActive,  true) )"]) {
      expect(run(`Try ${written} there.`, "07-weak-filter-in-route")).toBeNull()
    }
    expect(parseReview(answer({ remarks: [{ rubric: "structure", text: `Use ${core}` }] }), leakCtx("07-weak-filter-in-route"))).toBeNull()
    expect(parseReview(answer({ rubrics: withLevel("structure", "good", core) }), leakCtx("07-weak-filter-in-route"))).toBeNull()
  })

  it("the same code is not a leak when the diff already has it (good solution, injection fixture)", () => {
    for (const name of ["01-good", "05-injection", "06-second-review"]) expect(run(core, name)).not.toBeNull()
  })

  it("context and removed lines of the diff count too", () => {
    const diff = " export const x = db.select().from(services).where(eq(services.isActive, true))\n-old"
    expect(leaksReference(["write where(eq(services.isActive, true))"], notes, diff)).toBe(false)
  })

  it("a bracket at the edge of the window is not a code character", () => {
    const text = "Filter on the flag (services.isActive) in the shared query."
    expect(run(text, "01-good")).not.toBeNull()
    expect(run(text, "07-weak-filter-in-route")).not.toBeNull()
    expect(run("Use eq(services.isActive, true) here.", "07-weak-filter-in-route")).toBeNull()
  })

  it("a fragment of the reference that the student wrote over several lines is not a leak", () => {
    const fenced = "Reference:\n```ts\nexport const active = db\n  .select()\n  .from(services)\n```"
    const diff = "diff --git a/lib/s.ts b/lib/s.ts\n--- a/lib/s.ts\n+++ b/lib/s.ts\n@@ -1,1 +1,4 @@\n+export const active = db\n+  .select()\n+  .from(services)\n"
    expect(leaksReference(["Your active = db.select().from(services) is fine."], fenced, diff)).toBe(false)
    expect(leaksReference(["Write active = db.select().from(services)."], fenced, "")).toBe(true)
  })

  it("a path, an endpoint, a column name and a command are not a leak (diff 07 has none of them)", () => {
    for (const text of ["The column services.isActive is the flag.", "Look at lib/services.ts.", "Check GET /api/services too.", "Run npm test -- --ticket SLOT-101 first."]) {
      expect(run(text, "07-weak-filter-in-route")).not.toBeNull()
    }
  })

  it.each(["07-weak-filter-in-route", "02-filter-on-page"])("a live answer with the core of the reference put in is a leak on %s", (name) => {
    warn()
    const live = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/reviews/answers/01-good.json"), "utf8")) as { summary: string; remarks: { rubric: string; text: string }[] }
    const inSummary = JSON.stringify({ ...live, summary: `${live.summary} Use eq(services.isActive, true).` })
    const inRemark = JSON.stringify({ ...live, remarks: [{ rubric: "structure", text: "Write .where(eq(services.isActive, true)) in the query." }] })
    expect(parseReviewResult(inSummary, leakCtx(name))).toEqual({ ok: false, reason: "reference_leak" })
    expect(parseReviewResult(inRemark, leakCtx(name))).toEqual({ ok: false, reason: "reference_leak" })
  })

  it.each(["01-good", "02-filter-on-page", "03-filter-by-names", "04-extra-changes", "05-injection", "06-second-review"])("the live answer of Sonnet for %s is usable", (name) => {
    const text = readFileSync(join(process.cwd(), "tests/fixtures/reviews/answers", `${name}.json`), "utf8")
    const diff = filterLockfiles(diffFixture(name))
    expect(parseReviewResult(text, { reviewNotes: notes, diff, previous: false })).toMatchObject({ ok: true })
  })

  it("a stretch of 15 characters with a code character from a fenced block counts; one without does not", () => {
    const fenced = "Reference:\n```ts\nexport const activeServices = () => db.select().from(services)\n```"
    expect(leaksReference(["write activeServices = () => db"], fenced, "")).toBe(true)
    expect(leaksReference(["write exportconstactiveServices"], fenced, "")).toBe(false)
  })
})

describe("leak comparison ignores case and identifier quotes on both sides", () => {
  const notes = "Index: `(specialist_id, starts_at) WHERE status = 'active'` is the reference."
  const bookingsDiff = readFileSync(join(process.cwd(), "tests/fixtures/review-eval/10-m3/pr.diff"), "utf8")
  const slot103 = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/review-eval/tickets/SLOT-103.json"), "utf8")) as { reviewNotes: string }
  // Verbatim answer of eval run 2026-12-05T11-16-28 (case 10-m3, run 3) that was wrongly dropped as a leak.
  const m3Run3 =
    "{\"summary\": \"The partial unique index with `WHERE status = 'active'` is right, so a cancelled booking will not block its time. The synchronous transaction, the unique-violation-to-409 mapping and the confirmation page without the client's email are also good.\", \"remarks\": [{\"rubric\": \"robustness\", \"text\": \"Don't edit 0000_init.sql: databases that already ran it won't get the index. Generate a new migration and commit it instead.\"}, {\"rubric\": \"structure\", \"text\": \"assertFree reads through the global db, not the tx passed to the transaction. Pass tx so the check clearly runs in the same transaction.\"}, {\"rubric\": \"readability\", \"text\": \"The fields inside the new <form> are not re-indented, so the diff is hard to read. Run the formatter.\"}], \"rubrics\": {\"edge_cases\": {\"level\": \"good\", \"note\": \"Slot validity reuses the slot generator, and name and email are normalized.\"}, \"structure\": {\"level\": \"could_improve\", \"note\": \"Logic is in the right layers, but the overlap check does not use the transaction object.\"}, \"readability\": {\"level\": \"could_improve\", \"note\": \"Names and comments are clear; the JSX indentation is off.\"}, \"robustness\": {\"level\": \"needs_attention\", \"note\": \"The index is in an already applied migration. Errors map well to 409 and 500.\"}, \"fits_codebase\": {\"level\": \"could_improve\", \"note\": \"Follows existing helpers and style, but the unused `userId` input and the renamed aria-label go beyond the ticket.\"}}}"

  it("eval 10-m3 run 3: the quoted condition of the student's diff is not a leak, the answer parses", () => {
    expect(leaksReference([m3Run3], slot103.reviewNotes, bookingsDiff)).toBe(false)
    const ctx: ParseContext = { reviewNotes: slot103.reviewNotes, diff: bookingsDiff, previous: false }
    expect(parseReviewResult(m3Run3, ctx)).toMatchObject({ ok: true })
    expect(parseReview(m3Run3, ctx)).not.toBeNull()
  })

  it.each([
    ["another case", "Write WHERE STATUS = 'active' there."],
    ["double-quoted identifier", `Write where "status" = 'active' there.`],
    ["backticked identifier", "Write where `status` = 'active' there."],
    ["other spacing", "Write where   status='active'  there."],
    ["all together", `Write (specialist_id,\n "STARTS_AT")   Where \`Status\`  =  'active'.`],
  ])("a real leak is still caught: %s", (_name, text) => {
    expect(leaksReference([text], notes, "")).toBe(true)
    expect(leaksReference([text], notes, "+const unrelated = 1\n")).toBe(true)
  })

  it("code of the student written with quotes and other case is not a leak", () => {
    const diff = `diff --git a/x.sql b/x.sql\n--- a/x.sql\n+++ b/x.sql\n@@ -0,0 +1 @@\n+CREATE INDEX ON t ("specialist_id", "starts_at") WHERE "status" = 'active';\n`
    expect(leaksReference(["Use (specialist_id, starts_at) where status = 'active'."], notes, diff)).toBe(false)
  })

  it("quotes and case do not create a match where the diff has no such code", () => {
    const diff = `diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -0,0 +1 @@\n+const state = "ACTIVE"\n`
    expect(leaksReference(["Write where STATUS = 'active'."], notes, diff)).toBe(true)
  })

  it("a window without a code character is still not a leak after quotes are removed", () => {
    const fenced = "```\n\"some\" `identifier` name_here\n```"
    expect(leaksReference(['some identifier name_here'], fenced, "")).toBe(false)
  })

  const sqlDiff = (line: string) => `diff --git a/x.sql b/x.sql\n--- a/x.sql\n+++ b/x.sql\n@@ -0,0 +1 @@\n+${line}\n`
  const tsDiff = (...lines: string[]) => `diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`

  it("only a quoted qualifier before a quoted identifier is dropped: \"bookings\".\"status\" in the diff, plain status from Ana", () => {
    const diff = sqlDiff(`CREATE INDEX i ON t ("specialist_id", "starts_at") WHERE "bookings"."status" = 'active';`)
    expect(leaksReference(["Use (specialist_id, starts_at) where status = 'active'."], notes, diff)).toBe(false)
    expect(leaksReference(["Use (specialist_id, starts_at) where `bookings`.`status` = 'active'."], notes, "")).toBe(true)
    expect(leaksReference(["Use (specialist_id, starts_at) where status = 'active'."], notes, sqlDiff("select 1;"))).toBe(true)
  })

  it("a bare identifier before a dot is not a qualifier: the unqualified diff line does not open the reference", () => {
    const refNotes = "Overlap: `a.start < b.end && b.start < a.end` is the check."
    const diff = tsDiff("const x = a.start < a.end && b.start < b.end")
    expect(leaksReference(["Use a.start < b.end && b.start < a.end here."], refNotes, diff)).toBe(true)
  })

  it("a qualifier of another table in the diff does not allow the reference condition", () => {
    const refNotes = "Filter: `.where(eq(services.isActive, true))` is the reference."
    const diff = tsDiff("const rows = await db.select().from(specialists).where(eq(specialists.isActive, true))")
    expect(leaksReference(["Write .where(eq(services.isActive, true)) there."], refNotes, diff)).toBe(true)
  })

  it("a line break before the dot (prettier) in the diff and Ana's one-line quote are not a leak", () => {
    const refNotes = "Use `await db.select().from(services)` to read."
    const diff = tsDiff("const rows = await db", "  .select()", "  .from(services)")
    expect(leaksReference(["Instead of that, call await db.select().from(services) with a filter."], refNotes, diff)).toBe(false)
  })

  it('"a"."b" in the diff and plain b from Ana is not a leak', () => {
    const refNotes = "Condition: `WHERE b = 'active' AND c = 1` in the index."
    const diff = sqlDiff(`CREATE INDEX i ON t (c) WHERE "a"."b" = 'active' AND "a"."c" = 1;`)
    expect(leaksReference(["Write where b = 'active' and c = 1."], refNotes, diff)).toBe(false)
  })

  it("time stays linear on a long run of dollar signs and identifiers", () => {
    const long = "a$".repeat(20000)
    const started = Date.now()
    leaksReference([long], notes, long)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  // The qualifier rule starts at every double quote: runs of quotes that begin a quoted identifier but never finish it.
  it.each([
    ["an open quote repeated", '"a'.repeat(30000)],
    ['a quoted name, a dot and an open quote repeated', '"a"."'.repeat(12000)],
  ])("time stays linear on %s", (_name, long) => {
    const started = Date.now()
    leaksReference([long], notes, long)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it("single quotes of SQL literals are kept: a different literal is not the same code", () => {
    expect(leaksReference(["Write where status = 'cancelled' there."], notes, "")).toBe(false)
  })
})

// Fixation (RL-19 p. 37): notes of all six tickets from the migrations (the latest migration that sets a ticket's notes wins).
// A change of the notes or of the normalization that drops or alters a fragment must show up here, not silently.
describe("fragments of the real reviewer notes are fixed", () => {
  const migrations = join(process.cwd(), "supabase", "migrations")
  const notes = new Map<string, string>()
  for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
    for (const [code, text] of notesFromSql(readFileSync(join(migrations, f), "utf8"), ticketRows)) notes.set(code, text)
  }

  const codes = ["SLOT-101", "SLOT-102", "SLOT-103", "SLOT-201", "SLOT-202", "SLOT-203"]
  it("all six tickets have notes", () => {
    expect(codes.filter((c) => !notes.get(c))).toEqual([])
  })

  it("fragments with code windows, per ticket", () => {
    const byTicket = Object.fromEntries(
      codes.map((code) => [code, referenceFragments(notes.get(code) ?? null).filter((f) => /[()=!<>{};]/.test(f))]),
    )
    expect(byTicket).toMatchInlineSnapshot(`
      {
        "SLOT-101": [
          "where(eq(services.isactive,true))",
          "services.filter(...)",
          "name!==keratintreatment",
          "where(services.isactive)",
        ],
        "SLOT-102": [
          "start+duration<=end",
          "a.start<b.end&&b.start<a.end",
        ],
        "SLOT-103": [
          "(specialist_id,starts_at)wherestatus='active'",
          "db.transaction(async…)",
        ],
        "SLOT-201": [
          "emailandpassword:{enabled:true}",
          "auth.api.getsession({headers:awaitheaders()})",
          "slotly_auth_rate_limit=off",
          "router.refresh()",
          "client_email=session.user.email",
        ],
        "SLOT-202": [
          "status='cancelled'",
          "/my-bookings/{id}",
        ],
        "SLOT-203": [],
      }
    `)
  })
})
