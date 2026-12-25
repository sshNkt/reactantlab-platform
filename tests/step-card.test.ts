import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { StepCard } from "@/components/dashboard/ticket/step-card"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { dashboardCopy } from "@/lib/copy"
import { stepCardOf, type StepCardInput, type StepCardView } from "@/lib/dashboard/step-card"
import { stepHint } from "@/lib/dashboard/step-hint"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { noticeOf } from "@/lib/dashboard/criteria-view"
import { startOverOf, isUsableBranch } from "@/lib/dashboard/ticket-commands"
import { currentReport, currentStepKey, stepsOf } from "@/lib/dashboard/ticket-view"
import type { ReviewCardState } from "@/lib/reviews/screen"
import type { TestsResult } from "@/lib/tickets/types"

const REPO = "https://github.com/acme/slotly-ana"
const HEAD = "ab".repeat(20)
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;")
const { cards } = dashboardCopy.ticket.stepCard

const report = (over: Partial<TestsResult> = {}): TestsResult => ({
  version: 1, status: "passed", error_kind: null, block_reason: null, passed: 3, total: 3, head_sha: HEAD, pr_number: 4, ticket: "SLOT-101",
  run: { id: 1, attempt: 1, url: null, completed_at: "2027-01-12T10:00:00Z" }, criteria: [], ...over,
})

const ticket = (over: Partial<TicketItem> = {}): TicketItem =>
  ({
    id: "tr1", user_id: "u1", sprint_run_id: "sr1", ticket_id: "t1", code: "SLOT-101", position: 1, status: "in_progress", pr_number: null, head_sha: null, pr_branch: null,
    merged_head_sha: null, merged_pr_number: null, branch: "my-branch", read_at: "x", branch_pushed_at: "x", pushed_at: "x", attempts: 0, last_run_id: null,
    last_run_attempt: null, started_at: null, merged_at: null, tests_result: null, title: "T", type: "bugfix", description: "d", criteria: [], branchName: "slot-101-t",
    aiTip: null, mergedUnpassedPr: null, ...over,
  }) as TicketItem

const withPr = (over: Partial<TicketItem> = {}) => ticket({ status: "in_review", pr_number: 4, head_sha: HEAD, ...over })
const greenPr = (over: Partial<TicketItem> = {}) => withPr({ tests_result: report(), ...over })

type ReviewIn = NonNullable<StepCardInput["review"]>
const rv = (state: ReviewCardState, over: Partial<ReviewIn> = {}): ReviewIn => ({ state, recorded: true, approvedOnGithub: false, earlier: [], ...over })
const LIMIT = 5
const earlierN = (n: number): ReviewIn["earlier"] => Array.from({ length: n }, (_, i) => ({ id: `e${i}` }) as unknown as ReviewIn["earlier"][number]) 
const APPROVED: ReviewCardState = { kind: "approved", at: "x", detail: null, note: null }

/** The same wiring as `TicketScreen`. */
function pick(t: TicketItem, extra: { review?: ReviewIn; aiEnabled?: boolean; repoUrl?: string | null; reviewLimit?: number } = {}): StepCardView {
  const steps = stepsOf(t, t.status !== "locked")
  const mergedUnpassed = t.mergedUnpassedPr !== null && t.pr_number === null && t.status !== "done"
  const notice = mergedUnpassed ? { text: dashboardCopy.ticket.notices.mergedUnpassed, hard: false } : noticeOf(currentReport(t), t.code, "SLOT", t.type)
  return stepCardOf({
    ticket: t, steps, notice, mergedUnpassed, review: extra.review, repoUrl: "repoUrl" in extra ? (extra.repoUrl ?? null) : REPO,
    aiEnabled: extra.aiEnabled ?? true, reviewLimit: extra.reviewLimit ?? LIMIT, hint: stepHint(currentStepKey(steps), t.branchName, t.type),
  })
}
const idOf = (v: StepCardView) => (v.kind === "card" ? v.id : v.kind)

describe("stepCardOf: the five cards", () => {
  it("1: PR step", () => {
    const v = pick(ticket())
    expect(v).toMatchObject({ kind: "card", id: 1, title: "Open a pull request", commands: [], action: { label: "Open a pull request", href: `${REPO}/compare/main...my-branch?expand=1` } })
  })
  it("1: a PR closed without merge (no pr_number, old report) is still card 1", () => {
    expect(idOf(pick(ticket({ tests_result: report(), head_sha: HEAD, pushed_at: "x" })))).toBe(1)
  })
  it("2: Tests running, no current report", () => {
    expect(pick(withPr())).toMatchObject({ kind: "card", id: 2, title: "Tests are running", commands: [], action: null })
  })
  it("2: an old report of another head does not count as current", () => {
    expect(idOf(pick(withPr({ tests_result: report({ head_sha: "cd".repeat(20) }) })))).toBe(2)
  })
  it("3: failed tests, commands with the ticket code", () => {
    const v = pick(withPr({ tests_result: report({ status: "failed", passed: 1 }) }))
    expect(v).toMatchObject({ kind: "card", id: 3, title: "Some tests failed", commands: ["git add .", 'git commit -m "SLOT-101: fix failing tests"', "git push"], action: null })
  })
  it("4: pending review with AI on", () => {
    expect(idOf(pick(greenPr(), { review: rv({ kind: "pending" }) }))).toBe(4)
    expect(idOf(pick(greenPr(), { review: rv({ kind: "none" }, { recorded: false }) }))).toBe(4)
  })
  it("4: pending with limit - 1 earlier analyses is still card 4; at the limit or over it is the plain line", () => {
    expect(idOf(pick(greenPr(), { review: rv({ kind: "pending" }, { earlier: earlierN(LIMIT - 1) }) }))).toBe(4)
    expect(idOf(pick(greenPr(), { review: rv({ kind: "none" }, { recorded: false, earlier: earlierN(LIMIT - 1) }) }))).toBe(4)
    for (const n of [LIMIT, LIMIT + 5]) {
      expect(idOf(pick(greenPr(), { review: rv({ kind: "pending" }, { earlier: earlierN(n) }) }))).toBe("hint")
      expect(idOf(pick(greenPr(), { review: rv({ kind: "none" }, { recorded: false, earlier: earlierN(n) }) }))).toBe("hint")
    }
  })
  it("4: without a known limit (0) card 4 is not shown", () => {
    expect(idOf(pick(greenPr(), { review: rv({ kind: "pending" }), reviewLimit: 0 }))).toBe("hint")
  })
  it("5: approved with the limit spent is still card 5", () => {
    expect(idOf(pick(greenPr(), { review: rv(APPROVED, { approvedOnGithub: true, earlier: earlierN(LIMIT) }) }))).toBe(5)
  })
  it("5: approved on GitHub, link to the PR", () => {
    const v = pick(greenPr(), { review: rv(APPROVED, { approvedOnGithub: true }) })
    expect(v).toMatchObject({ kind: "card", id: 5, title: "Merge your pull request", action: { label: "Open pull request", href: `${REPO}/pull/4` } })
  })
  it.each(["limit", "offline", "too-big"] as const)("5: approved with note %s", (note) => {
    expect(idOf(pick(greenPr(), { review: rv({ ...APPROVED, note }, { approvedOnGithub: true }) }))).toBe(5)
  })
  it("5: no repoUrl, no button", () => {
    expect(pick(greenPr(), { review: rv(APPROVED, { approvedOnGithub: true }), repoUrl: null })).toMatchObject({ id: 5, action: null })
  })
})

describe("stepCardOf: the current line stays", () => {
  const cases: Array<[string, () => StepCardView]> = [
    ["merged without passing tests", () => pick(ticket({ mergedUnpassedPr: 3, merged_head_sha: HEAD, merged_pr_number: 3, tests_result: report({ pr_number: 3 }) }))],
    ["build_failed", () => pick(withPr({ tests_result: report({ status: "error", error_kind: "build_failed" }) }))],
    ["tests not run", () => pick(withPr({ tests_result: report({ status: "error", error_kind: "no_report" }) }))],
    ["no_tests", () => pick(withPr({ tests_result: report({ status: "error", error_kind: "no_tests" }) }))],
    ["hard block", () => pick(withPr({ tests_result: report({ status: "failed", block_reason: "tests_or_ci_modified" }) }))],
    ["review not loaded", () => pick(greenPr())],
    ["gave up", () => pick(greenPr(), { review: rv({ kind: "gave-up" }) })],
    ["blocked", () => pick(greenPr(), { review: rv({ kind: "blocked", at: "x", reason: "tests_or_ci_modified" }) })],
    ["none and recorded", () => pick(greenPr(), { review: rv({ kind: "none" }) })],
    ["approved without the approve on GitHub", () => pick(greenPr(), { review: rv(APPROVED) })],
    ["head already recorded as merged, ticket not done", () => pick(greenPr({ merged_head_sha: HEAD }), { review: rv({ kind: "pending" }) })],
    ["head already recorded as merged, approved on GitHub", () => pick(greenPr({ merged_head_sha: HEAD }), { review: rv(APPROVED, { approvedOnGithub: true }) })],
    ["pending, AI off", () => pick(greenPr(), { review: rv({ kind: "pending" }), aiEnabled: false })],
    ["none and not recorded, AI off", () => pick(greenPr(), { review: rv({ kind: "none" }, { recorded: false }), aiEnabled: false })],
  ]
  it.each(cases)("%s", (_n, run) => expect(run()).toEqual({ kind: "hint" }))

  it("read, branch, push: no card", () => {
    expect(pick(ticket({ read_at: null, branch_pushed_at: null, pushed_at: null }))).toEqual({ kind: "hint" })
    expect(pick(ticket({ branch_pushed_at: null, pushed_at: null }))).toEqual({ kind: "hint" })
    expect(pick(ticket({ pushed_at: null }))).toEqual({ kind: "hint" })
  })
  it("locked and done: no card", () => {
    expect(pick(ticket({ status: "locked" }))).toEqual({ kind: "hint" })
    expect(pick(withPr({ status: "done" }))).toEqual({ kind: "hint" })
  })
})

describe("compare link", () => {
  it("uses the actual branch", () => expect(pick(ticket({ branch: "feature/x" }))).toMatchObject({ action: { href: `${REPO}/compare/main...feature/x?expand=1` } }))
  it("an unsafe branch falls back to the ticket branch name", () => {
    expect(pick(ticket({ branch: "-evil" }))).toMatchObject({ action: { href: `${REPO}/compare/main...slot-101-t?expand=1` } })
    expect(pick(ticket({ branch: "a b" }))).toMatchObject({ action: { href: `${REPO}/compare/main...slot-101-t?expand=1` } })
  })
  it("both unsafe or no repoUrl: no button", () => {
    expect(pick(ticket({ branch: "a b", branchName: "--x" }))).toMatchObject({ id: 1, action: null })
    expect(pick(ticket(), { repoUrl: null })).toMatchObject({ id: 1, action: null })
  })
  it("the safety rule is shared with the start-over commands", () => {
    expect(isUsableBranch("-x")).toBe(false)
    expect(isUsableBranch(null)).toBe(false)
    expect(isUsableBranch("ok/branch")).toBe(true)
    expect(startOverOf({ type: "bugfix", status: "in_progress", branch: "-x", branchName: "slot-101-t" })).toMatchObject({ kind: "commands" })
  })
})

describe("texts", () => {
  it("verbatim from the spec", () => {
    expect(cards).toEqual([
      { title: "Open a pull request", text: "Your code is on GitHub. A pull request shows your changes to the team, so they can be tested and reviewed. Check the changes, click Create pull request, then come back here." },
      { title: "Tests are running", text: "This can take a few minutes. The results show up here by themselves." },
      { title: "Some tests failed", text: "See the failed criteria below. Fix the code, then commit and push to the same branch. Your pull request updates by itself." },
      { title: "Tests passed", text: "Ana is reviewing your pull request. Her comments show up below." },
      { title: "Merge your pull request", text: "Tests passed and your pull request is approved. On GitHub, click Merge pull request, then Confirm merge." },
    ])
    expect(dashboardCopy.ticket.stepCard.openPr).toBe("Open a pull request")
    expect(dashboardCopy.ticket.stepCard.openExisting).toBe("Open pull request")
  })
  it("the commit message carries the ticket code", () => {
    expect(dashboardCopy.ticket.stepCard.fixCommands("SLOT-207")[1]).toBe('git commit -m "SLOT-207: fix failing tests"')
  })
})

describe("code_review", () => {
  const kai = (over: Partial<TicketItem> = {}) => ticket({ type: "code_review", branch: null, ...over })
  it("tests and merge: the current hint in the frame", () => {
    const t = kai({ status: "in_review", pr_number: 4, head_sha: HEAD })
    expect(pick(t)).toEqual({ kind: "framed-hint", stepKey: "tests", hint: { text: dashboardCopy.ticket.testsHint } })
    expect(pick({ ...t, tests_result: report() })).toEqual({ kind: "framed-hint", stepKey: "merge", hint: { text: dashboardCopy.ticket.kaiHints.merge } })
  })
  it("failed tests: framed hint too", () => {
    expect(pick(kai({ status: "in_review", pr_number: 4, head_sha: HEAD, tests_result: report({ status: "failed" }) }))).toMatchObject({ kind: "framed-hint", stepKey: "tests" })
  })
  it("pr step has no hint: nothing", () => expect(pick(kai())).toEqual({ kind: "hint" }))
  it("branch and push: no frame", () => {
    expect(pick(kai({ branch_pushed_at: null, pushed_at: null }))).toEqual({ kind: "hint" })
    expect(pick(kai({ pushed_at: null }))).toEqual({ kind: "hint" })
  })
  it("the section has an accessible name from the step", () => {
    const out = html(createElement(StepCard, { view: { kind: "framed-hint", stepKey: "merge", hint: { text: "T" } } }))
    expect(out).toContain('aria-label="Merge"')
    expect(out).not.toContain("<h2")
  })
})

describe("rendering", () => {
  const screen = (t: TicketItem, extra: Record<string, unknown> = {}) =>
    html(createElement(TicketScreen, { ticket: t, opensAfter: null, repo: "acme/slotly-ana", ticketPrefix: "SLOT", ...extra }))

  it("the card replaces the grey hint, with a labelled heading and no live region", () => {
    const out = screen(ticket())
    expect(out).toContain(esc(cards[0].text))
    expect(out).toContain('aria-labelledby="step-card-title"')
    expect(out).toContain('id="step-card-title"')
    expect(out).not.toContain("first-ticket-guide-title")
    expect(out).not.toContain(esc(dashboardCopy.ticket.prHint))
    expect(out).toContain('target="_blank"')
    expect(out).toContain('rel="noopener noreferrer"')
    const section = out.slice(out.indexOf('aria-labelledby="step-card-title"'))
    expect(section.slice(0, section.indexOf("</section>"))).not.toMatch(/role="status"|aria-live/)
  })
  it("the failed card shows the commands", () => {
    const out = screen(withPr({ tests_result: report({ status: "failed", passed: 1 }) }))
    expect(out).toContain(esc('git commit -m "SLOT-101: fix failing tests"'))
  })
  it("AI off: the merge card is replaced by the plain line", () => {
    const rev = { state: { kind: "pending" } as ReviewCardState, earlier: [], recorded: true, approvedOnGithub: false }
    expect(screen(greenPr(), { review: rev, aiEnabled: false })).toContain(esc(dashboardCopy.ticket.mergeHint))
    expect(screen(greenPr(), { review: rev, aiEnabled: true, reviewLimit: LIMIT })).toContain(esc(cards[3].text))
  })
  it("steps before the push keep the plain hint", () => {
    expect(screen(ticket({ pushed_at: null }), {})).toContain(esc(dashboardCopy.ticket.pushHint))
  })
})
