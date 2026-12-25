import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { ReviewSection } from "@/components/dashboard/ticket/review-section"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { feedEvent } from "@/lib/dashboard/feed"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { currentReview, loadReviewScreen, toCurrentReview, type CurrentReview } from "@/lib/reviews/read"
import { cardStateOf, homeSignals, toReviewDetail, type ReviewCardState } from "@/lib/reviews/screen"
import { HEAD, memoryReviewStore, seedPending, testsResult } from "./stubs/review-world"
import { RUBRICS_GOOD } from "./stubs/review-fixtures"

const NOW = new Date("2027-01-12T10:05:00Z")
const AT = "2027-01-12T10:00:00Z"
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const scores = (over: Record<string, unknown> = {}) => ({
  v: 1,
  summary: "You fixed it in the shared query.",
  remarks: [{ rubric: "structure", text: "Keep the sort in one place." }],
  rubrics: { ...RUBRICS_GOOD, edge_cases: { level: "could_improve", note: "Think about an empty list." }, robustness: { level: "needs_attention", note: "No error path." } },
  previous: false,
  ...over,
})

const review = (over: Partial<CurrentReview> = {}): CurrentReview => ({
  id: "r1", headSha: HEAD, status: "done", verdict: "approve", blockReason: null, aiOutcome: "ok", githubReviewId: 9, reusedFrom: null, closeReason: null, updatedAt: AT,
  analysis: { comment: "COMMENT-OF-THE-PR", rubricScores: scores() }, ...over,
})

describe("toReviewDetail", () => {
  it("translates rubric keys and levels", () => {
    const d = toReviewDetail(scores())!
    expect(d.summary).toBe("You fixed it in the shared query.")
    expect(d.rubrics.map((r) => [r.key, r.level])).toEqual([
      ["edgeCases", "improve"], ["structure", "good"], ["readability", "good"], ["robustness", "attention"], ["fitsCodebase", "good"],
    ])
    expect(d.rubrics[0].comment).toBe("Think about an empty list.")
    expect(d.remarks).toEqual([{ rubric: "structure", text: "Keep the sort in one place." }])
  })

  it("reads a record written before the previous flag existed", () => {
    const { previous, ...old } = scores()
    void previous
    expect(toReviewDetail(old)).not.toBeNull()
  })

  it("drops remarks it cannot read", () => {
    const d = toReviewDetail(scores({ remarks: [{ rubric: "nope", text: "x" }, { rubric: "structure", text: " " }, 5, { rubric: "readability", text: "ok" }] }))!
    expect(d.remarks).toEqual([{ rubric: "readability", text: "ok" }])
    expect(toReviewDetail(scores({ remarks: "x" }))!.remarks).toEqual([])
  })

  it.each([
    ["not an object", "x"],
    ["null", null],
    ["no summary", scores({ summary: "  " })],
    ["summary not a string", scores({ summary: 5 })],
    ["no rubrics", scores({ rubrics: undefined })],
    ["a rubric missing", scores({ rubrics: { edge_cases: RUBRICS_GOOD.edge_cases } })],
    ["a bad level", scores({ rubrics: { ...RUBRICS_GOOD, structure: { level: "great", note: "" } } })],
    ["empty record", {}],
  ])("%s -> null", (_name, value) => expect(toReviewDetail(value)).toBeNull())
})

describe("cardStateOf", () => {
  const kinds = (r: CurrentReview | null) => cardStateOf(r).kind
  it("none without a record", () => expect(kinds(null)).toBe("none"))
  it("pending: green tests, the review is not finished", () => expect(kinds(review({ status: "pending", analysis: null }))).toBe("pending"))
  it("approved with the analysis for ok and reused", () => {
    for (const aiOutcome of ["ok", "reused"] as const) expect(cardStateOf(review({ aiOutcome }))).toMatchObject({ kind: "approved", note: null, detail: { summary: "You fixed it in the shared query." } })
  })
  it.each([["limit", "limit"], ["budget", "offline"], ["too_large", "too-big"]] as const)("%s -> approved with the note %s and no analysis", (aiOutcome, note) => {
    expect(cardStateOf(review({ aiOutcome, analysis: null }))).toEqual({ kind: "approved", at: AT, detail: null, note })
  })
  it.each(["error", "stub", null] as const)("%s -> the header only", (aiOutcome) => {
    expect(cardStateOf(review({ aiOutcome, analysis: null }))).toEqual({ kind: "approved", at: AT, detail: null, note: null })
  })
  it("an analysis that cannot be read -> the header only", () => {
    expect(cardStateOf(review({ analysis: { comment: "c", rubricScores: { v: 1 } } }))).toEqual({ kind: "approved", at: AT, detail: null, note: null })
  })
  it("gave_up only by close_reason", () => {
    expect(kinds(review({ closeReason: "gave_up" }))).toBe("gave-up")
    // done + approve + no github review id is NOT gave up on its own
    expect(kinds(review({ githubReviewId: null, aiOutcome: "error", analysis: null }))).toBe("approved")
  })
  it.each(["stale", "kai_pr"] as const)("%s -> no card", (closeReason) => expect(kinds(review({ closeReason }))).toBe("none"))
  it("changes requested: a block of tests or CI -> blocked; failed tests -> no card", () => {
    expect(kinds(review({ verdict: "changes_requested", blockReason: "tests_or_ci_modified", aiOutcome: null, analysis: null }))).toBe("blocked")
    expect(kinds(review({ verdict: "changes_requested", blockReason: "tests_failed", aiOutcome: null, analysis: null }))).toBe("none")
    expect(kinds(review({ verdict: "changes_requested", blockReason: null, aiOutcome: null, analysis: null }))).toBe("none")
  })
})

describe("homeSignals", () => {
  it("approved: the bot's review id on a done approve, the PR open", () => {
    expect(homeSignals(review(), true)).toEqual({ approved: true, reviewGaveUp: false })
    expect(homeSignals(review(), false).approved).toBe(false)
    expect(homeSignals(review({ githubReviewId: null }), true).approved).toBe(false)
    expect(homeSignals(review({ status: "pending" }), true).approved).toBe(false)
    expect(homeSignals(review({ closeReason: "kai_pr" }), true).approved).toBe(false)
    expect(homeSignals(null, true)).toEqual({ approved: false, reviewGaveUp: false })
  })
  it("gave up only by close_reason", () => {
    expect(homeSignals(review({ closeReason: "gave_up" }), true)).toEqual({ approved: false, reviewGaveUp: true })
  })
})

describe("loadReviewScreen", () => {
  it("the state of the current head and the earlier readable reviews, without the current one", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, { status: "done", ai_outcome: "ok", comment: "c", rubric_scores: scores(), github_review_id: 5 })
    const old = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: "cd".repeat(20), gradeRunId: 800, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
    Object.assign(m.rows.get(old.id)!, { ai_outcome: "ok", comment: "c", rubric_scores: scores({ summary: "Earlier text." }) })
    const bad = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: "ef".repeat(20), gradeRunId: 700, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
    Object.assign(m.rows.get(bad.id)!, { ai_outcome: "ok", comment: "c", rubric_scores: { v: 1 } })
    const out = await loadReviewScreen(m.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })
    expect(out.state).toMatchObject({ kind: "approved" })
    expect(out.earlier.map((e) => [e.id, e.detail.summary])).toEqual([[old.id, "Earlier text."]])
    expect(id).not.toBe(old.id)
  })

  const doneRow = async (m: ReturnType<typeof memoryReviewStore>, sha: string, run: number, over: Record<string, unknown>) => {
    const r = await m.store.upsertForGrade({ userId: "u1", ticketRunId: "t1", headSha: sha, gradeRunId: run, gradeRunAttempt: 1, verdict: "approve", blockReason: null, status: "done" })
    Object.assign(m.rows.get(r.id)!, { comment: "c", rubric_scores: scores({ summary: `S${run}` }), ...over })
    return r.id
  }

  it("reused copies are not listed as earlier reviews", async () => {
    const m = memoryReviewStore()
    await seedPending(m, { status: "done", ai_outcome: "ok", comment: "c", rubric_scores: scores(), github_review_id: 5 })
    const copy = await doneRow(m, "cd".repeat(20), 800, { ai_outcome: "reused" })
    const out = await loadReviewScreen(m.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })
    expect(out.earlier.map((e) => e.id)).not.toContain(copy)
  })

  it("the current review is a copy of X: X (the same analysis) is not listed either, other ok reviews are", async () => {
    const m = memoryReviewStore()
    const x = await doneRow(m, "cd".repeat(20), 800, { ai_outcome: "ok" })
    const other = await doneRow(m, "ef".repeat(20), 700, { ai_outcome: "ok" })
    await seedPending(m, { status: "done", ai_outcome: "reused", reused_from: x, comment: "c", rubric_scores: scores(), github_review_id: 5 })
    const out = await loadReviewScreen(m.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })
    expect(out.earlier.map((e) => e.id)).toEqual([other])
  })

  it("approvedOnGithub: true with the bot's approve on GitHub, false without it or without a record", async () => {
    const withId = memoryReviewStore()
    await seedPending(withId, { status: "done", ai_outcome: "ok", comment: "c", rubric_scores: scores(), github_review_id: 5 })
    expect((await loadReviewScreen(withId.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })).approvedOnGithub).toBe(true)
    const noId = memoryReviewStore()
    await seedPending(noId, { status: "done", ai_outcome: "ok", comment: "c", rubric_scores: scores(), github_review_id: null })
    expect((await loadReviewScreen(noId.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })).approvedOnGithub).toBe(false)
    const none = memoryReviewStore()
    expect((await loadReviewScreen(none.store, "u1", { id: "t1", head_sha: HEAD, tests_result: testsResult() })).approvedOnGithub).toBe(false)
  })

  it("no head: no state", async () => {
    const m = memoryReviewStore()
    expect((await loadReviewScreen(m.store, "u1", { id: "t1", head_sha: null, tests_result: null })).state).toEqual({ kind: "none" })
    expect(await currentReview(m.store, "u1", { id: "t1", head_sha: null, tests_result: null })).toBeNull()
  })

  it("toCurrentReview carries close_reason", () => {
    const row = { id: "r", head_sha: HEAD, grade_run_id: 1, grade_run_attempt: 1, status: "done", verdict: "approve", block_reason: null, ai_outcome: "error", comment: null, rubric_scores: {}, github_review_id: null, close_reason: "gave_up", updated_at: AT, reused_from: null } as const
    expect(toCurrentReview(row, { tests_result: null }).closeReason).toBe("gave_up")
  })
})

describe("the review block on the screen", () => {
  const section = (state: ReviewCardState, earlier: Parameters<typeof ReviewSection>[0]["earlier"] = []) => html(createElement(ReviewSection, { state, earlier, now: NOW }))
  const detail = toReviewDetail(scores())!

  it("pending: the approved line, animated only without reduced motion", () => {
    const out = section({ kind: "pending" })
    expect(out).toContain("Ana is reviewing your pull request…")
    expect(out).toContain('role="status"')
    expect(out).toContain("motion-safe:animate-pulse")
    expect(out).not.toMatch(/(?<!motion-safe:)animate-pulse/)
  })

  it("approved with the analysis: header, summary, remarks, five rubrics, advisory", () => {
    const out = section({ kind: "approved", at: AT, detail, note: null })
    for (const text of ["Ana", "Approved", "You fixed it in the shared query.", "Keep the sort in one place.", "Edge cases", "Structure", "Readability", "Robustness", "Fits the codebase", "Could improve", "Needs attention", "Think about an empty list.", "Advisory: These don&#x27;t block your merge. Tests do."]) {
      expect(out).toContain(text)
    }
    expect(out).not.toContain("COMMENT-OF-THE-PR")
  })

  it("model text is escaped", () => {
    const evil = { ...detail, summary: "<script>alert(1)</script>" }
    const out = section({ kind: "approved", at: AT, detail: evil, note: null })
    expect(out).not.toContain("<script>")
    expect(out).toContain("&lt;script&gt;")
  })

  it.each([
    ["limit", "Ana has reviewed this ticket 5 times. Get the tests green — the bot will approve on passing tests."],
    ["offline", "The AI team is offline for now. Tests and merges still work."],
    ["too-big", "This change is too big to review. Smaller pull requests are easier to review."],
  ] as const)("approved with the note %s", (note, text) => {
    const out = section({ kind: "approved", at: AT, detail: null, note })
    expect(out).toContain("Approved")
    expect(out).toContain(text.replace("'", "&#x27;"))
    expect(out).not.toContain("Edge cases")
  })

  it("Advisory only with an analysis: not with a note, the header alone or gave up", () => {
    const advisory = "Advisory: These don&#x27;t block your merge. Tests do."
    expect(section({ kind: "approved", at: AT, detail, note: null })).toContain(advisory)
    for (const note of ["limit", "offline", "too-big", null] as const) expect(section({ kind: "approved", at: AT, detail: null, note })).not.toContain("Advisory")
    expect(section({ kind: "gave-up" })).not.toContain("Advisory")
    expect(section({ kind: "pending" })).not.toContain("Advisory")
    expect(section({ kind: "blocked", at: AT, reason: "tests_or_ci_modified" })).not.toContain("Advisory")
  })

  it("error or stub: only the header", () => {
    const out = section({ kind: "approved", at: AT, detail: null, note: null })
    expect(out).toContain("Approved")
    expect(out).not.toContain("Edge cases")
    expect(out).not.toContain("Earlier reviews")
  })

  it("gave up: its own line, no header", () => {
    const out = section({ kind: "gave-up" })
    expect(out).toContain("Ana couldn&#x27;t review this commit. Push a new commit to try again.")
    expect(out).not.toContain("Approved")
  })

  it("blocked: Changes requested and the red banner with the approved block text", () => {
    const out = section({ kind: "blocked", at: AT, reason: "tests_or_ci_modified" })
    expect(out).toContain("Changes requested")
    expect(out).toContain('role="alert"')
    expect(out).toContain("This PR changes tests or CI settings. Revert the changes in .github/, tests/, package.json and package-lock.json, then push again.")
  })

  it("none: nothing", () => expect(section({ kind: "none" })).toBe(""))

  it("earlier reviews are folded in a details element with their count; shown even without a current card", () => {
    const earlier = [{ id: "a", at: AT, detail }, { id: "b", at: AT, detail }]
    const out = section({ kind: "none" }, earlier)
    expect(out).toContain("<details")
    expect(out).toContain("Earlier reviews (2)")
    expect(section({ kind: "approved", at: AT, detail, note: null }, earlier)).toContain("Earlier reviews (2)")
  })

  const ticket = (over: Partial<TicketItem> = {}): TicketItem =>
    ({
      id: "tr1", user_id: "u1", sprint_run_id: "sr1", ticket_id: "t1", code: "SLOT-101", position: 1, status: "in_review", pr_number: 4, head_sha: HEAD, pr_branch: null,
      merged_head_sha: null, merged_pr_number: null, branch: null, read_at: "x", branch_pushed_at: null, pushed_at: null, attempts: 1, last_run_id: null, last_run_attempt: null,
      started_at: null, merged_at: null, tests_result: null, title: "T", type: "bugfix", description: "d", criteria: [], branchName: "slot-101-t", aiTip: null, mergedUnpassedPr: null, ...over,
    }) as TicketItem
  const screen = (t: TicketItem, rev?: Parameters<typeof TicketScreen>[0]["review"]) => html(createElement(TicketScreen, { ticket: t, opensAfter: null, repo: "o/r", ticketPrefix: "SLOT", review: rev, now: NOW }))

  it("the ticket screen shows the block under the PR, and nothing without a PR", () => {
    const rev = { state: { kind: "pending" } as ReviewCardState, earlier: [], recorded: true, approvedOnGithub: false }
    expect(screen(ticket(), rev)).toContain("Ana is reviewing your pull request…")
    expect(screen(ticket({ pr_number: null }), rev)).not.toContain("Ana is reviewing")
    expect(screen(ticket())).not.toContain("Ana is reviewing")
  })
})

describe("Home state 8 and the feed", () => {
  const card = (ticketOver: Record<string, unknown>) =>
    html(
      createElement(NextStepCard, {
        accessStatus: "active",
        run: { invite_status: "accepted", repo: "org/slotly-x" } as never,
        progress: { sprintPosition: 1, sprintDone: false, ticket: { code: "SLOT-101", tests: "passed", passed: 3, total: 3, ...ticketOver } },
      }),
    )

  it("approved: the line with the code and Merge on GitHub linking to the PR", () => {
    const out = card({ approved: true, pr: 4 })
    expect(out).toContain("Ana approved SLOT-101. You can merge.")
    expect(out).toContain("Merge on GitHub")
    expect(out).toContain('href="https://github.com/org/slotly-x/pull/4"')
    expect(out).not.toContain("SLOT-102")
  })

  it("gave up: its own line and Open ticket", () => {
    const out = card({ reviewGaveUp: true })
    expect(out).toContain("Ana couldn&#x27;t review this commit. Push a new commit to try again.")
    expect(out).toContain("Open ticket")
  })

  it("never shows the old line", () => expect(card({ approved: true, pr: 4 })).not.toContain("Ana left a review"))

  it("the feed line: Ana approved SLOT-NNN, linked to the ticket; nothing for a row without a ticket", () => {
    expect(feedEvent({ id: "1", kind: "review_approved", params: { ticket: "SLOT-102" }, url: null, created_at: AT })).toEqual({
      id: "1", text: "Ana approved SLOT-102", href: "/app/ticket?ticket=SLOT-102", at: AT,
    })
    expect(feedEvent({ id: "2", kind: "review_approved", params: {}, url: null, created_at: AT })).toBeNull()
    expect(feedEvent({ id: "3", kind: "review_changes_requested", params: { ticket: "SLOT-102" }, url: null, created_at: AT })).toBeNull()
  })
})
