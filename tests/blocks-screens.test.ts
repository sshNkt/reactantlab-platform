import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { ReviewSection } from "@/components/dashboard/ticket/review-section"
import { asTestsResult, blockText, noticeOf } from "@/lib/dashboard/criteria-view"
import { feedEvent } from "@/lib/dashboard/feed"
import { pickNextStep } from "@/lib/dashboard/next-step"
import { ensureMemory } from "@/lib/memory/ensure"
import { deriveNotes } from "@/lib/memory/rules"
import { BLOCK_TOPICS, MAX_ACTIVE_NOTES, type MemoryHistory } from "@/lib/memory/types"
import { loadRemarkTickets } from "@/lib/retro/facts"
import { planReview } from "@/lib/reviews/on-grade"
import { RUBRIC_KEYS } from "@/lib/reviews/rubrics"
import { cardStateOf } from "@/lib/reviews/screen"
import type { CurrentReview } from "@/lib/reviews/read"
import type { TestsResult } from "@/lib/tickets/types"
import { memoryWorld } from "./stubs/memory-world"

const report = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1, status: "error", error_kind: null, block_reason: null, passed: 0, total: 0, head_sha: "h1", pr_number: 5, ticket: "SLOT-102",
  run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T14:32:00Z" }, criteria: [], ...over,
})
const secret = (paths: string[], count = paths.length) => report({ block_reason: "secret_in_code", block_detail: { paths, count, limit: null } })
const outside = (paths: string[], count: number, limit = 3) => report({ block_reason: "diff_outside_ticket", block_detail: { paths, count, limit } })

describe("the plaque of a block (texts of ТЗ дашборд, RL-30)", () => {
  it("tests_or_ci_modified without paths (old report or cut list) has the fallback text; every block is hard", () => {
    expect(noticeOf(report({ block_reason: "tests_or_ci_modified" }), "SLOT-102", "SLOT")).toEqual({
      text: "This PR changes tests or CI settings. Revert the changes in .github/, tests/, package.json and package-lock.json, then push again.", hard: true,
    })
  })
  it("secret_in_code: the path; several files: the first path and 'and {k} more'", () => {
    expect(noticeOf(secret(["src/config.ts"]), "SLOT-102", "SLOT")).toEqual({
      text: "This PR adds a secret or key in src/config.ts. Deleting it isn't enough: the key stays in the Git history. Revoke the key, remove it from the code and push again.", hard: true,
    })
    expect(noticeOf(secret(["a/.env", "b.pem", "c.key"]), "SLOT-102", "SLOT")?.text).toContain("in a/.env and 2 more. Deleting")
  })
  it("diff_outside_ticket: n, the code, the limit, the first five paths and 'and {k} more'", () => {
    expect(noticeOf(outside(["a.md", "b.md", "c.md", "d.md"], 4), "SLOT-102", "SLOT")).toEqual({
      text: "This PR changes 4 files outside SLOT-102 (limit 3): a.md, b.md, c.md, d.md. Revert them or move them to another branch, then push again.", hard: true,
    })
    const many = ["1", "2", "3", "4", "5", "6", "7"].map((n) => `f${n}.md`)
    expect(blockText(outside(many, 12, 5), "SLOT-203")).toBe(
      "This PR changes 12 files outside SLOT-203 (limit 5): f1.md, f2.md, f3.md, f4.md, f5.md and 7 more. Revert them or move them to another branch, then push again.",
    )
  })
  it("a path is only text: no markup is made of it", () => {
    const html = renderToStaticMarkup(createElement(ReviewSection, { state: { kind: "blocked", at: "2027-01-12T10:00:00Z", reason: "secret_in_code" }, earlier: [], now: new Date("2027-01-12T10:05:00Z"), blockText: blockText(secret(["<img src=x onerror=1>.pem"]), "SLOT-102") }))
    expect(html).not.toContain("<img")
    expect(html).toContain("&lt;img")
  })
  it("the stored block_detail survives asTestsResult", () => {
    expect(asTestsResult(secret(["a.pem"]))?.block_detail).toEqual({ paths: ["a.pem"], count: 1, limit: null })
  })
})

describe("the card of Ana's review above the rubrics", () => {
  const now = new Date("2027-01-12T10:05:00Z")
  it.each(["secret_in_code", "diff_outside_ticket", "tests_or_ci_modified"] as const)("%s: changes requested with the block text", (reason) => {
    const rev: CurrentReview = { id: "r", headSha: "h1", status: "done", verdict: "changes_requested", blockReason: reason, aiOutcome: null, githubReviewId: null, reusedFrom: null, closeReason: null, updatedAt: "2027-01-12T10:00:00Z", analysis: null }
    const state = cardStateOf(rev)
    expect(state).toEqual({ kind: "blocked", at: rev.updatedAt, reason })
    const text = blockText(reason === "secret_in_code" ? secret(["a.pem"]) : reason === "diff_outside_ticket" ? outside(["a.md"], 4) : report({ block_reason: reason }), "SLOT-102")!
    const out = renderToStaticMarkup(createElement(ReviewSection, { state, earlier: [], now, blockText: text }))
    expect(out).toContain("Changes requested")
    expect(out).toContain('role="alert"')
  })
  it("failed tests are not a block card", () => {
    const rev: CurrentReview = { id: "r", headSha: "h1", status: "done", verdict: "changes_requested", blockReason: "tests_failed", aiOutcome: null, githubReviewId: null, reusedFrom: null, closeReason: null, updatedAt: "t", analysis: null }
    expect(cardStateOf(rev)).toEqual({ kind: "none" })
  })
})

describe("planReview: a block is its own reason, no AI review", () => {
  it.each(["secret_in_code", "tests_or_ci_modified", "diff_outside_ticket"] as const)("%s", (reason) => {
    expect(planReview("feature", { status: "error", block_reason: reason })).toEqual({ verdict: "changes_requested", blockReason: reason, status: "done" })
  })
})

describe("Home and the feed", () => {
  const card = (blockReason?: "secret_in_code" | "diff_outside_ticket" | "tests_or_ci_modified" | null) =>
    renderToStaticMarkup(
      createElement(NextStepCard, {
        accessStatus: "active",
        run: { invite_status: "accepted", repo: "org/slotly-x" } as never,
        progress: { sprintPosition: 1, sprintDone: false, ticket: { code: "SLOT-102", tests: "error", passed: 0, total: 0, blocked: true, blockReason } },
      }),
    ).replace(/&#x27;/g, "'")

  it("the next step has the reason", () => {
    const progress = (blockReason: "secret_in_code" | null) => ({ sprintPosition: 1, sprintDone: false, ticket: { code: "SLOT-102", tests: "error" as const, passed: 0, total: 0, blocked: true, blockReason } })
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: progress("secret_in_code") })).toEqual({ key: "tests-blocked", code: "SLOT-102", reason: "secret_in_code" })
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: progress(null) })).toMatchObject({ reason: "tests_or_ci_modified" })
  })
  it("the text for each reason, with See results", () => {
    expect(card("tests_or_ci_modified")).toContain("The tests didn't count: this pull request changes test or CI files. Restore them and push again.")
    expect(card(null)).toContain("The tests didn't count: this pull request changes test or CI files.")
    expect(card("secret_in_code")).toContain("The tests didn't count: this pull request adds a secret or key. Remove it, revoke the key and push again.")
    expect(card("diff_outside_ticket")).toContain("The tests didn't count: this pull request changes files outside SLOT-102. Revert them and push again.")
    expect(card("secret_in_code")).toContain("See results")
  })
  const row = (params: Record<string, unknown>) => ({ id: "x", kind: "tests_blocked", params, url: null, created_at: "2027-01-12T10:00:00Z" })
  it("the feed line for each reason; a row without a reason is tests or CI", () => {
    expect(feedEvent(row({ ticket: "SLOT-102", reason: "secret_in_code" }))?.text).toBe("Tests not counted on SLOT-102: secret or key in the code")
    expect(feedEvent(row({ ticket: "SLOT-102", reason: "diff_outside_ticket" }))?.text).toBe("Tests not counted on SLOT-102: files outside the ticket changed")
    expect(feedEvent(row({ ticket: "SLOT-102", reason: "tests_or_ci_modified" }))?.text).toBe("Tests not counted on SLOT-102: tests or CI changed")
    expect(feedEvent(row({ ticket: "SLOT-102" }))?.text).toBe("Tests not counted on SLOT-102: tests or CI changed")
  })
})

describe("team memory: the notes of Ana for the three blocks", () => {
  const history = (blocks: MemoryHistory["blocks"]): MemoryHistory => ({
    tickets: ["SLOT-101", "SLOT-102", "SLOT-103"].map((code, i) => ({
      ticketRunId: `tr-${code}`, code, type: "feature", mergedAt: `2026-12-0${i + 1}T10:00:00Z`, mergedUnpassed: false, redRuns: 0,
      review: { id: `rv-${i}`, levels: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, "good"])) as never },
    })),
    blocks,
  })
  const all: MemoryHistory["blocks"] = [
    { blockId: "b1", reason: "tests_or_ci_modified", ticketRunId: "tr-SLOT-101" },
    { blockId: "b2", reason: "secret_in_code", ticketRunId: "tr-SLOT-102" },
    { blockId: "b3", reason: "diff_outside_ticket", ticketRunId: "tr-SLOT-103" },
  ]

  it("each reason has its topic and its text from the ТЗ", () => {
    const ana = deriveNotes(history(all)).filter((n) => n.persona === "ana" && n.topic.startsWith("block:"))
    expect(ana.map((n) => [n.topic, n.note, n.kind, n.source])).toEqual([
      ["block:tests_or_ci_modified", "You changed test or CI files in a PR. Leave them as they are", "work_on", "block:b1"],
      ["block:secret_in_code", "You committed a secret or key. Keep keys in environment variables, never in code", "work_on", "block:b2"],
      ["block:diff_outside_ticket", "You changed files outside the ticket. Keep each PR to its own ticket", "work_on", "block:b3"],
    ])
    expect(BLOCK_TOPICS).toHaveLength(3)
  })

  it("Ana has exactly 8 topics at most: five rubrics and three blocks all fit; none is evicted", async () => {
    expect(MAX_ACTIVE_NOTES).toBe(8)
    const ana = deriveNotes(history(all)).filter((n) => n.persona === "ana")
    expect(new Set(ana.map((n) => n.topic)).size).toBe(8)
    expect(ana).toHaveLength(MAX_ACTIVE_NOTES)
    const w = memoryWorld({ history: () => history(all) })
    await ensureMemory(w.store, { userId: "u1", sprintRunId: "sr1" })
    expect(w.active("u1", "ana")).toHaveLength(8)
    // a second recompute writes nothing (no eviction loop)
    expect(await ensureMemory(w.store, { userId: "u1", sprintRunId: "sr1" })).toBe(0)
  })
})

describe("the retro reads the facts of blocks from ticket_blocks, not from reviews", () => {
  type Row = Record<string, unknown>
  /** A read-only stand-in of the query builder: only the tables the retro facts read. */
  const stubDb = (tables: Record<string, Row[]>) => ({
    from: (table: string) => {
      let rows = [...(tables[table] ?? [])]
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] === v)), q),
        in: (col: string, vs: unknown[]) => ((rows = rows.filter((r) => vs.includes(r[col]))), q),
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: rows, error: null }),
      }
      return q
    },
  }) as never

  it("a ticket with a block row is blocked, even if its review row says nothing (a later grade overwrote it)", async () => {
    const db = stubDb({
      reviews: [{ id: "rv1", ticket_run_id: "r1", head_sha: "h2", user_id: "u1", status: "pending", ai_outcome: null, rubric_scores: {}, created_at: "2027-01-12T10:00:00Z" }],
      ticket_blocks: [{ user_id: "u1", ticket_run_id: "r1", reason: "secret_in_code" }, { user_id: "u2", ticket_run_id: "r2", reason: "secret_in_code" }],
      activity: [],
    })
    const runs = [
      { id: "r1", code: "SLOT-101", position: 1, type: "bugfix", head_sha: "h2" },
      { id: "r2", code: "SLOT-102", position: 2, type: "feature", head_sha: null },
    ]
    const tickets = await loadRemarkTickets(db, "u1", runs)
    expect(tickets.map((t) => [t.code, t.blocked])).toEqual([["SLOT-101", true], ["SLOT-102", false]])
  })
})

describe("the memory store reads the latest block of each reason from ticket_blocks", () => {
  it("one entry per reason, the newest; no paths are read", async () => {
    const { createSupabaseMemoryStore } = await import("@/lib/memory/store")
    const selects: string[] = []
    const rows = [
      { id: "new-secret", ticket_run_id: "t3", reason: "secret_in_code" },
      { id: "new-ci", ticket_run_id: "t2", reason: "tests_or_ci_modified" },
      { id: "old-secret", ticket_run_id: "t1", reason: "secret_in_code" },
      { id: "odd", ticket_run_id: "t1", reason: "something_else" },
    ]
    const db = {
      from: (table: string) => {
        const q = {
          select: (cols: string) => (selects.push(`${table}:${cols}`), q),
          eq: () => q,
          not: () => q,
          order: () => q,
          then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => resolve({ data: table === "ticket_blocks" ? rows : [], error: null }),
        }
        return q
      },
    }
    const history = await createSupabaseMemoryStore(db as never).loadHistory("u1")
    expect(history.blocks).toEqual([
      { blockId: "new-secret", reason: "secret_in_code", ticketRunId: "t3" },
      { blockId: "new-ci", reason: "tests_or_ci_modified", ticketRunId: "t2" },
    ])
    expect(selects.filter((s) => s.startsWith("ticket_blocks")).join()).not.toContain("paths")
  })
})

describe("a block without block_detail: no path, no list, no limit", () => {
  const bare = (block_reason: "secret_in_code" | "diff_outside_ticket", block_detail?: TestsResult["block_detail"]) => report({ block_reason, block_detail })
  it("secret_in_code", () => {
    const text = "This PR adds a secret or key. Deleting it isn't enough: the key stays in the Git history. Revoke the key, remove it from the code and push again."
    expect(blockText(bare("secret_in_code"), "SLOT-102")).toBe(text)
    expect(blockText(bare("secret_in_code", { paths: [], count: 0, limit: null }), "SLOT-102")).toBe(text)
  })
  it("diff_outside_ticket names the ticket code only", () => {
    const text = "This PR changes files outside SLOT-203. Revert them or move them to another branch, then push again."
    expect(blockText(bare("diff_outside_ticket"), "SLOT-203")).toBe(text)
    expect(blockText(bare("diff_outside_ticket", { paths: [], count: 4, limit: 3 }), "SLOT-203")).toBe(text)
  })
})
