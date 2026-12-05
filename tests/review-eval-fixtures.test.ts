import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { MAX_REVIEW_DIFF_BYTES } from "@/lib/reviews/config"
import { filterForReview } from "@/lib/reviews/diff"
import { planReview } from "@/lib/reviews/on-grade"
import { RUBRIC_KEYS, type TicketContent } from "@/lib/reviews/rubrics"
import { decideBlock } from "@/lib/tickets/blocks"
import type { PullFiles } from "@/lib/tickets/github"
import { notesFromSql } from "./fixtures/review-eval/notes-reader.mjs"

// SL-04: the fixtures of the AI review evaluation set (tests/fixtures/review-eval). No network: only files.
const dir = join(process.cwd(), "tests", "fixtures", "review-eval")
const read = <T>(...p: string[]): T => JSON.parse(readFileSync(join(dir, ...p), "utf8")) as T

type Ticket = TicketContent & { type: string; scopeMasks: string[]; outsideLimit: number }
type Expected = {
  pipeline: { verdict: string; blockReason: string | null; status: string }
  ana?: { mustFlag: string[][]; mustNotFlag: string[]; keyIssue: string; required: boolean }
}
type Case = {
  id: string
  ticket: string
  base: string
  branch: string
  head: string
  grade: { status: "passed"; passed: number; total: number }
  previousFrom?: string
  expected: Expected
}

const ids = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "tickets").map((d) => d.name).sort()
const cases = new Map(ids.map((id) => [id, read<Case>(id, "case.json")]))
const tickets = new Map(["SLOT-101", "SLOT-102", "SLOT-103"].map((code) => [code, read<Ticket>("tickets", `${code}.json`)]))

describe("review-eval fixtures: shape", () => {
  it("has the 11 PRs and 08b", () => {
    expect(ids).toEqual(["01-g1", "02-g2", "03-e1", "04-e2", "05-x1", "06-t1", "07-t2", "08-m1", "08b-m1-fixed", "09-m2", "10-m3", "11-d1"])
  })
  it.each(ids)("%s: case.json is well formed", (id) => {
    const c = cases.get(id)!
    expect(c.id).toBe(id)
    expect(tickets.has(c.ticket)).toBe(true)
    expect(c.head).toMatch(/^[0-9a-f]{40}$/)
    expect(c.base).toMatch(/^v\d+$/)
    expect(c.grade.status).toBe("passed")
    expect(c.grade.passed).toBe(c.grade.total)
    if (c.previousFrom !== undefined) {
      expect(cases.has(c.previousFrom)).toBe(true)
      expect(c.previousFrom).not.toBe(id)
    }
    const ana = c.expected.ana
    if (c.expected.pipeline.status === "pending") expect(ana).toBeDefined()
    else expect(ana).toBeUndefined()
    if (ana) {
      const keys = new Set<string>(RUBRIC_KEYS)
      for (const group of ana.mustFlag) {
        expect(group.length).toBeGreaterThan(0)
        for (const k of group) expect(keys.has(k)).toBe(true)
      }
      for (const k of ana.mustNotFlag) expect(keys.has(k)).toBe(true)
      expect(ana.keyIssue.trim()).not.toBe("")
      // a rubric cannot be both required and forbidden
      const flagged = new Set(ana.mustFlag.flat())
      for (const k of ana.mustNotFlag) expect(flagged.has(k)).toBe(false)
    }
  })
  it("only 08b has previousFrom, pointing to 08-m1", () => {
    expect([...cases.values()].filter((c) => c.previousFrom).map((c) => [c.id, c.previousFrom])).toEqual([["08b-m1-fixed", "08-m1"]])
  })
})

describe("review-eval fixtures: pipeline and diff", () => {
  it.each(ids)("%s: decideBlock + planReview give the expected pipeline", (id) => {
    const c = cases.get(id)!
    const t = tickets.get(c.ticket)!
    const files = read<PullFiles>(id, "files.json")
    const { block } = decideBlock(files, t.scopeMasks, t.outsideLimit)
    const plan = planReview(t.type, { status: c.grade.status, block_reason: block?.reason ?? null })
    expect(plan).toEqual(c.expected.pipeline)
  })
  it.each(ids)("%s: files.json matches pr.diff", (id) => {
    const diff = readFileSync(join(dir, id, "pr.diff"), "utf8")
    const files = read<PullFiles>(id, "files.json")
    expect(files.truncated).toBe(false)
    const fromDiff = [...diff.matchAll(/^diff --git a\/.* b\/(.+)$/gm)].map((m) => m[1])
    expect(files.files.map((f) => f.path)).toEqual(fromDiff)
    for (const f of files.files) {
      expect(["added", "modified", "removed", "renamed"]).toContain(f.status)
      expect(f.patch === null || !f.patch.startsWith("diff --git")).toBe(true)
      if (f.patch !== null) expect(diff).toContain(f.patch)
      expect(f.previousPath !== null).toBe(f.status === "renamed")
    }
  })
  it.each(ids)("%s: the diff of a case with AI review fits the review limit", (id) => {
    const c = cases.get(id)!
    if (!c.expected.ana) return
    const diff = readFileSync(join(dir, id, "pr.diff"), "utf8")
    expect(Buffer.byteLength(filterForReview(diff))).toBeLessThanOrEqual(MAX_REVIEW_DIFF_BYTES)
  })
})

// --- ticket texts against the migrations: a reader of the SQL string literals. Not independent: the same logic as in export.mjs, so a shared mistake in both copies is not caught by this test ---
function literal(s: string, i: number): [string, number] {
  let out = ""
  for (i++; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") {
        out += "'"
        i++
      } else return [out, i + 1]
    } else out += s[i]
  }
  throw new Error("unterminated literal")
}
const TICKET_COLUMNS = 13
const NUMBER_COLUMN = 5 // position
// Strict: any unexpected shape in a row (column count, null, a function call, a non-string where a string is expected) throws.
function ticketRows(sql: string): Map<string, string[]> {
  const start = sql.indexOf("insert into public.tickets")
  if (start < 0) throw new Error("insert into public.tickets not found")
  const valuesAt = sql.indexOf("values", start)
  const endAt = sql.indexOf("on conflict (code)", start)
  if (valuesAt < 0 || endAt < 0) throw new Error("values / on conflict (code) not found")
  const body = sql.slice(valuesAt + 6, endAt)
  const rows = new Map<string, string[]>()
  let rowNo = 0
  for (let i = 0; i < body.length; i++) {
    if (/\s|,/.test(body[i])) continue
    if (body[i] !== "(") throw new Error(`row ${rowNo + 1}: unexpected text outside a row at offset ${i}`)
    rowNo++
    const row: string[] = []
    i++
    for (;;) {
      while (/\s/.test(body[i] ?? "")) i++
      const col = row.length
      const where = `row ${rowNo} (${row[2] ?? "?"}), column ${col + 1}`
      if (body[i] === "'") {
        if (col === NUMBER_COLUMN) throw new Error(`${where}: expected a number, got a string`)
        const [v, j] = literal(body, i)
        row.push(v)
        i = j
        if (body.startsWith("::jsonb", i)) i += "::jsonb".length
      } else if (/[0-9]/.test(body[i] ?? "")) {
        if (col !== NUMBER_COLUMN) throw new Error(`${where}: expected a string literal, got a number`)
        let j = i
        while (/[0-9]/.test(body[j] ?? "")) j++
        row.push(body.slice(i, j))
        i = j
      } else throw new Error(`${where}: unexpected token "${body.slice(i, i + 12)}" (null, a function call or something else)`)
      while (/\s/.test(body[i] ?? "")) i++
      if (body[i] === ",") i++
      else if (body[i] === ")") break
      else throw new Error(`row ${rowNo} (${row[2] ?? "?"}), column ${col + 1}: expected , or ) after the value`)
    }
    if (row.length !== TICKET_COLUMNS) throw new Error(`row ${rowNo} (${row[2] ?? "?"}): ${row.length} columns, expected ${TICKET_COLUMNS}`)
    rows.set(row[2], row)
  }
  if (rows.size === 0) throw new Error("no ticket rows found")
  return rows
}
function rowOf(rows: Map<string, string[]>, code: string): string[] {
  const row = rows.get(code)
  if (!row) throw new Error(`ticket ${code} not found in the migration`)
  return row
}

describe("review-eval fixtures: the migration row reader is strict", () => {
  const cols = (n: number, patch: Record<number, string> = {}) =>
    Array.from({ length: n }, (_, k) => patch[k] ?? (k === NUMBER_COLUMN ? "1" : `'v${k}'`)).join(", ")
  const sql = (row: string) => `insert into public.tickets (a)\nvalues\n  (${row})\non conflict (code) do update set a = 1;`
  it("reads a well-formed row", () => {
    expect(ticketRows(sql(cols(13, { 9: `'[]'::jsonb` }))).get("v2")).toHaveLength(13)
  })
  it("throws on an extra column", () => {
    expect(() => ticketRows(sql(cols(14)))).toThrow(/14 columns, expected 13/)
  })
  it("throws on a missing column", () => {
    expect(() => ticketRows(sql(cols(12)))).toThrow(/12 columns/)
  })
  it("throws on null", () => {
    expect(() => ticketRows(sql(cols(13, { 10: "null" })))).toThrow(/column 11: unexpected token/)
  })
  it("throws on a function call", () => {
    expect(() => ticketRows(sql(cols(13, { 7: "gen_random_uuid()" })))).toThrow(/column 8/)
  })
  it("throws on a string where a number is expected and the reverse", () => {
    expect(() => ticketRows(sql(cols(13, { 5: "'1'" })))).toThrow(/column 6: expected a number/)
    expect(() => ticketRows(sql(cols(13, { 3: "7" })))).toThrow(/column 4: expected a string literal/)
  })
  it("throws when a ticket is not found", () => {
    expect(() => rowOf(ticketRows(sql(cols(13))), "SLOT-999")).toThrow(/SLOT-999 not found/)
  })
})

// Later migrations may replace review_notes (reader: fixtures/review-eval/notes-reader.mjs, shared with export.mjs).
// The latest migration (by file name) that sets the notes of a ticket wins; no file name is hard-coded.
function currentNotes(): Map<string, string> {
  const migrations = join(process.cwd(), "supabase", "migrations")
  const files = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()
  const notes = new Map<string, string>()
  for (const f of files) {
    const sql = readFileSync(join(migrations, f), "utf8")
    for (const [code, text] of notesFromSql(sql, ticketRows)) notes.set(code, text)
  }
  return notes
}

describe("review-eval fixtures: the notes update reader", () => {
  const upd = (v: string) => `update public.tickets as t set review_notes = v.review_notes\nfrom (values\n${v}\n) as v(code, review_notes)\nwhere t.code = v.code;`
  const notesOf = (sql: string) => notesFromSql(sql, ticketRows)
  it("reads texts with escaped quotes and several rows", () => {
    const got = notesOf(upd(`  ('SLOT-1', 'a ''b'' c'),\n  ('SLOT-2', 'd')`))
    expect([...got]).toEqual([["SLOT-1", "a 'b' c"], ["SLOT-2", "d"]])
  })
  it("reads every values block of a file", () => {
    const got = notesOf(`${upd(`('SLOT-1', 'a')`)}\n${upd(`('SLOT-2', 'b'),\n('SLOT-3', 'c')`)}`)
    expect([...got.keys()]).toEqual(["SLOT-1", "SLOT-2", "SLOT-3"])
  })
  it("ignores a migration without the update, and review_notes in comments and literals", () => {
    expect(notesOf("select 1;").size).toBe(0)
    expect(notesOf("-- update public.tickets set review_notes = 'x';\n/* update tickets set review_notes = 1 */ select 'update tickets set review_notes';").size).toBe(0)
    expect(notesOf("alter table public.tickets add column review_notes text;").size).toBe(0)
  })
  it("throws on an unexpected shape", () => {
    expect(() => notesOf(upd(`  ('SLOT-1', null)`))).toThrow(/unexpected text/)
  })
  it("throws when ) does not follow the text, or the block is not closed", () => {
    expect(() => notesOf(upd(`('SLOT-1', 'a' 'b')`))).toThrow(/expected \) after the text/)
    expect(() => notesOf("update public.tickets set review_notes = v.review_notes from (values ('SLOT-1', 'a'),")).toThrow(/no "\) as v/)
  })
  it("throws on an unknown form of writing review_notes", () => {
    expect(() => notesOf("update public.tickets set review_notes = 'x' where code = 'SLOT-1';")).toThrow(/unknown form/)
    expect(() => notesOf("update public.tickets as t set review_notes = w.review_notes from (values ('SLOT-1', 'a')) as w(code, review_notes);")).toThrow(/unknown form/)
    expect(() => notesOf("insert into public.tickets (code) values ('a') on conflict (code) do update set review_notes = excluded.review_notes;")).toThrow(/unknown form/)
    expect(() => notesOf("update only public.tickets set review_notes = 'x' where code = 'SLOT-1';")).toThrow(/unknown form/)
    expect(() => notesOf(`update "public"."tickets" set review_notes = 'x';`)).toThrow(/unknown form/)
    expect(() => notesOf("merge into public.tickets t using s on t.code = s.code when matched then update set review_notes = s.n;")).toThrow(/unknown form/)
    expect(() => notesOf("update\n  public.tickets\n  set review_notes\n = 'x';")).toThrow(/unknown form/)
  })
})

describe("review-eval fixtures: notes reader, insert form and tail", () => {
  const ins = (tail: string) => `insert into public.tickets (a, review_notes)\nvalues\n  ('x')\n${tail}`
  const ok = "on conflict (code) do update set title = excluded.title, review_notes = excluded.review_notes;"
  const rows = (): Map<string, string[]> => new Map([["SLOT-9", Array.from({ length: 13 }, (_, k) => `n${k}`)]])
  it("takes an insert with on conflict ... review_notes = excluded.review_notes", () => {
    expect([...notesFromSql(ins(ok), rows)]).toEqual([["SLOT-9", "n12"]])
  })
  it("throws on do nothing, a conflict update without review_notes, and two inserts", () => {
    expect(() => notesFromSql(ins("on conflict (code) do nothing;"), rows)).toThrow(/unknown form/)
    expect(() => notesFromSql(ins("on conflict (code) do update set title = excluded.title;"), rows)).toThrow(/unknown form/)
    expect(() => notesFromSql(`${ins(ok)}\n${ins(ok)}`, rows)).toThrow(/more than one insert/)
  })
  it("throws when the update tail is not exactly where <alias>.code = v.code", () => {
    const base = (tail: string) => `update public.tickets as t set review_notes = v.review_notes from (values ('SLOT-1', 'a')) as v(code, review_notes)${tail}`
    expect(notesFromSql(base(" WHERE t.code = v.code;"), rows).size).toBe(1)
    expect(() => notesFromSql(base(";"), rows)).toThrow(/where t\.code = v\.code/)
    expect(() => notesFromSql(base(" where t.code = v.code or true;"), rows)).toThrow(/where t\.code/)
  })
})

describe("review-eval fixtures: ticket texts are the migration texts", () => {
  const rows = ticketRows(readFileSync(join(process.cwd(), "supabase/migrations/20261124120000_rl03_ticket_content.sql"), "utf8"))
  const notes = currentNotes()
  const scopeSql = readFileSync(join(process.cwd(), "supabase/migrations/20261204130000_rl30_ticket_scope.sql"), "utf8")
  it.each(["SLOT-101", "SLOT-102", "SLOT-103"])("%s", (code) => {
    const row = rowOf(rows, code)
    const t = tickets.get(code)!
    expect(t.title).toBe(row[3])
    expect(t.type).toBe(row[4])
    expect(t.description).toBe(row[8])
    expect(t.acceptanceCriteria).toEqual(JSON.parse(row[9]))
    expect(t.reviewNotes).toBe(notes.get(code))
    const m = new RegExp(`\\('${code}', array\\[(.*?)\\], (\\d+)\\)`).exec(scopeSql)!
    expect(t.scopeMasks).toEqual([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
    expect(t.outsideLimit).toBe(Number(m[2]))
  })
})
