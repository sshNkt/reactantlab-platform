import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"
import { TeamScreen } from "@/components/dashboard/team/team-screen"
import { TicketEmpty } from "@/components/dashboard/ticket/ticket-empty"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import type { TicketItem } from "@/lib/dashboard/load-sprint"

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const ticket = (over: Partial<TicketItem> = {}): TicketItem =>
  ({
    id: "tr1", user_id: "u1", sprint_run_id: "sr1", ticket_id: "t1", code: "SLOT-101", position: 1, status: "open",
    pr_number: null, head_sha: null, pr_branch: null, merged_head_sha: null, merged_pr_number: null, branch: null, read_at: "x",
    branch_pushed_at: null, pushed_at: null, attempts: 0, last_run_id: null, last_run_attempt: null, started_at: null, merged_at: null,
    tests_result: null, title: "T", type: "bugfix", description: "d", criteria: [], branchName: "slot-101-t", aiTip: null, mergedUnpassedPr: null,
    ...over,
  }) as TicketItem

const screen = (t: TicketItem) => html(createElement(TicketScreen, { ticket: t, opensAfter: null, repo: "o/r", ticketPrefix: "SLOT" }))

describe("empty states of the live walkthrough", () => {
  it("standup: empty text, header, the button to the real ticket, no earlier standups", () => {
    const out = html(createElement(StandupScreen, { position: { day: 1, sprint: 1 }, today: null, earlier: [] }))
    expect(out).toContain("No standups yet. Your team checks in here once you start shipping tickets.")
    expect(out).toContain("Standup · Day 1 · Sprint 1")
    expect(out).toContain('href="/app/ticket"')
    expect(out).toContain("Open today&#x27;s ticket")
    expect(out).not.toContain("Earlier standups")
  })
  it("standup: plain header without a run", () => {
    expect(html(createElement(StandupScreen, { position: null, today: null, earlier: [] }))).not.toContain("Day")
  })
  const retroData = (feedback: "none" | "sent" | "skipped", action: { kind: "start-sprint" } | { kind: "view-work"; repoUrl: string | null }) => ({
    finished: true as const,
    sprintRunId: "11111111-1111-4111-8111-111111111111",
    feedback,
    action,
    remarks: [{ persona: "ana" as const, text: "Every pull request this sprint passed my first review without notes." }],
    workOnNext: "Next sprint — check edge cases: empty and boundary inputs slip through",
    view: { sprint: 1, name: "First booking, end to end", date: "2027-01-13T10:00:00Z", days: 2, tiles: { closed: 3, tries: 4, questions: 5 }, timeline: [{ day: 1, ticket: "SLOT-101", tries: 1 }] },
  })
  const retro = (data: Parameters<typeof retroData>) => html(createElement(RetroScreen, { data: retroData(...data) }))
  it("retro: three tiles, a reply of the team and the Work on next block", () => {
    const out = retro(["none", { kind: "start-sprint" }])
    expect(out).toContain("Questions to Kai")
    expect(out).toContain("Every pull request this sprint passed my first review without notes.")
    expect(out).toContain("Work on next")
    expect(out).toContain("Next sprint — check edge cases")
  })
  it("retro: no Work on next block without a source", () => {
    const out = html(createElement(RetroScreen, { data: { ...retroData("none", { kind: "start-sprint" }), workOnNext: null } }))
    expect(out).not.toContain("Work on next")
  })
  it("retro: message while the sprint is open", () => {
    expect(html(createElement(RetroScreen, { data: { finished: false } }))).toContain("Retro opens when every ticket in the sprint is merged.")
  })
  it("retro: summary and the form, but no Start Sprint 2 / View your work before an answer", () => {
    const out = retro(["none", { kind: "start-sprint" }])
    expect(out).toContain("Sprint 1 · First booking, end to end — shipped")
    expect(out).toContain("Send")
    expect(out).not.toContain("Start Sprint 2")
    expect(out).not.toContain("Sprint complete")
    const last = retro(["none", { kind: "view-work", repoUrl: "https://github.com/o/r" }])
    expect(last).not.toContain("View your work")
  })
  it("retro: after Skip the form is gone and the button shows, with no thanks line", () => {
    const out = retro(["skipped", { kind: "start-sprint" }])
    expect(out).toContain("Start Sprint 2")
    expect(out).not.toContain("Send")
    expect(out).not.toContain("Thanks")
  })
  it("retro: after Send the thanks line (role status) and the button show", () => {
    const out = retro(["sent", { kind: "start-sprint" }])
    expect(out).toContain("Thanks — this goes straight to the people building ReactantLab.")
    expect(out).toContain('role="status"')
    expect(out).toContain("Start Sprint 2")
  })
  it("retro: View your work after the last sprint opens the repository in a new tab, once answered", () => {
    const out = retro(["skipped", { kind: "view-work", repoUrl: "https://github.com/o/r" }])
    expect(out).toContain("View your work")
    expect(out).toContain('href="https://github.com/o/r"')
    expect(out).toContain('rel="noopener noreferrer"')
  })
  it("team: empty memory, no explainer, no Ask Kai", () => {
    const out = html(createElement(TeamScreen, { notes: [] }))
    expect(out).toContain("Nothing yet. Your team learns how you work as you ship tickets.")
    expect(out).not.toContain("Delete anything")
    expect(out).not.toContain("Ask Kai")
  })
})

describe("RL-07: ticket screen before the project starts", () => {
  it("title, the approved text and Home as a link to /app", () => {
    const out = html(createElement(TicketEmpty))
    expect(out).toMatch(/<h1[^>]*>Ticket<\/h1>/)
    expect(out).toContain('No ticket yet. Start your project on <a')
    expect(out).toContain('href="/app"')
    // The class `underline` itself, not `underline-offset-4` (a \b match would accept the offset class alone).
    expect(out).toMatch(/<a[^>]*class="(?:[^"]*\s)?underline(?:\s[^"]*)?"/)
    expect(out).toMatch(/<a[^>]*class="[^"]*\bunderline-offset-4\b[^"]*"/)
    expect(out).toContain(">Home</a> to get your first one.")
  })
})

describe("ticket right column", () => {
  it("has no AI tip for a null or blank field, and no chat", () => {
    for (const aiTip of [null, ""]) {
      const out = screen(ticket({ aiTip }))
      expect(out).not.toContain("AI tip")
      expect(out).not.toContain("Ask Kai")
      expect(out).not.toContain("messages left")
      expect(out).toContain("Commands")
    }
  })
  it("shows the AI tip when it is set", () => {
    const out = screen(ticket({ aiTip: "Start from the edge cases." }))
    expect(out).toContain("AI tip")
    expect(out).toContain("Start from the edge cases.")
  })
  it("locked ticket: no right column", () => {
    expect(screen(ticket({ status: "locked", aiTip: "tip" }))).not.toContain("AI tip")
  })
})

describe("no mock data", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    )
  it("lib/mock is gone and nothing imports it", () => {
    expect(existsSync("lib/mock")).toBe(false)
    for (const f of ["app", "components", "lib"].flatMap(walk)) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/lib\/mock|\.\/mock["'/]/)
    }
  })
})

describe("RL-10: chat with Kai and standup on the screens", () => {
  it("the chat block and the mobile button are absent without the chat prop (no AI key)", () => {
    const out = screen(ticket())
    expect(out).not.toContain("Ask Kai")
    expect(out).not.toContain("messages left")
  })
  it("with the chat: field, counter, empty hint, mobile button; after the limit the busy line", () => {
    const out = html(createElement(TicketScreen, { ticket: ticket(), opensAfter: null, repo: "o/r", ticketPrefix: "SLOT", chat: { messages: [], messagesLeft: 15 } }))
    expect(out).toContain("Ask Kai about this ticket")
    expect(out).toContain("15 messages left")
    expect(out).toContain("Stuck on the spec, a test or an error? Ask Kai.")
    expect(out).toContain('aria-label="Close"')
    const limit = html(createElement(TicketScreen, { ticket: ticket(), opensAfter: null, repo: "o/r", ticketPrefix: "SLOT", chat: { messages: [{ id: "1", role: "kai", text: "hi" }], messagesLeft: 0 } }))
    expect(limit).toContain("Kai is busy. Try the spec or the tests.")
    expect(limit).not.toContain("Stuck on the spec")
  })
  it("a locked ticket has no chat even when the prop is passed", () => {
    const out = html(createElement(TicketScreen, { ticket: ticket({ status: "locked" }), opensAfter: "SLOT-101", repo: "o/r", ticketPrefix: "SLOT", chat: { messages: [], messagesLeft: 15 } }))
    expect(out).not.toContain("messages left")
  })
  it("standup with a snapshot: header, replies, earlier list", () => {
    const line = (text: string) => [{ persona: "ana" as const, text }]
    const out = html(
      createElement(StandupScreen, {
        position: { day: 2, sprint: 1 },
        today: { id: "s2", day: 2, sprint: 1, date: "2027-01-12T10:00:00Z", lines: line("Today it's SLOT-102.") },
        earlier: [{ id: "s1", day: 1, sprint: 1, date: "2027-01-11T10:00:00Z", lines: line("Welcome.") }],
      }),
    )
    expect(out).toContain("Standup · Day 2 · Sprint 1")
    expect(out).toContain("Today it&#x27;s SLOT-102.")
    expect(out).toContain("Earlier standups")
  })
})
