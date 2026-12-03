import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { MAX_REVIEW_DIFF_BYTES } from "@/lib/reviews/config"
import { filterLockfiles } from "@/lib/reviews/diff"
import { planReview } from "@/lib/reviews/on-grade"
import { RUBRIC_KEYS, type TicketContent } from "@/lib/reviews/rubrics"
import { decideBlock } from "@/lib/tickets/blocks"
import type { PullFiles } from "@/lib/tickets/github"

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
  it("has the 10 PRs and 08b", () => {
    expect(ids).toEqual(["01-g1", "02-g2", "03-e1", "04-e2", "05-x1", "06-t1", "07-t2", "08-m1", "08b-m1-fixed", "09-m2", "10-m3"])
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
    expect(Buffer.byteLength(filterLockfiles(diff))).toBeLessThanOrEqual(MAX_REVIEW_DIFF_BYTES)
  })
})

// --- ticket texts against the migrations: an independent reader of the SQL string literals ---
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
function ticketRows(sql: string): Map<string, string[]> {
  const start = sql.indexOf("insert into public.tickets")
  const body = sql.slice(sql.indexOf("values", start) + 6, sql.indexOf("on conflict (code)", start))
  const rows = new Map<string, string[]>()
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "(") continue
    const row: string[] = []
    for (i++; body[i] !== ")"; ) {
      if (body[i] === "'") {
        const [v, j] = literal(body, i)
        row.push(v)
        i = j
      } else if (/[0-9]/.test(body[i])) {
        let j = i
        while (/[0-9]/.test(body[j])) j++
        row.push(body.slice(i, j))
        i = j
      } else i++
    }
    rows.set(row[2], row)
  }
  return rows
}

describe("review-eval fixtures: ticket texts are the migration texts", () => {
  const rows = ticketRows(readFileSync(join(process.cwd(), "supabase/migrations/20261124120000_rl03_ticket_content.sql"), "utf8"))
  const scopeSql = readFileSync(join(process.cwd(), "supabase/migrations/20261204130000_rl30_ticket_scope.sql"), "utf8")
  it.each(["SLOT-101", "SLOT-102", "SLOT-103"])("%s", (code) => {
    const row = rows.get(code)!
    const t = tickets.get(code)!
    expect(t.title).toBe(row[3])
    expect(t.type).toBe(row[4])
    expect(t.description).toBe(row[8])
    expect(t.acceptanceCriteria).toEqual(JSON.parse(row[9]))
    expect(t.reviewNotes).toBe(row[12])
    const m = new RegExp(`\\('${code}', array\\[(.*?)\\], (\\d+)\\)`).exec(scopeSql)!
    expect(t.scopeMasks).toEqual([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
    expect(t.outsideLimit).toBe(Number(m[2]))
  })
})
