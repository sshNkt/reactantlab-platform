import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"
import { TeamScreen } from "@/components/dashboard/team/team-screen"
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
  it("retro: message while the sprint is open, summary when finished, no placeholder line", () => {
    expect(html(createElement(RetroScreen, { data: { finished: false } }))).toContain("Retro opens when every ticket in the sprint is merged.")
    const done = html(
      createElement(RetroScreen, {
        data: {
          finished: true,
          sprintRunId: "11111111-1111-4111-8111-111111111111",
          feedback: "skipped",
          action: { kind: "start-sprint" },
          view: { sprint: 1, name: "First booking, end to end", date: "2027-01-13T10:00:00Z", days: 2, tiles: { closed: 3, tries: 4 }, timeline: [{ day: 1, ticket: "SLOT-101", tries: 1 }] },
        },
      }),
    )
    expect(done).toContain("Sprint 1 · First booking, end to end — shipped")
    expect(done).toContain("Start Sprint 2")
    expect(done).not.toContain("Retro opens")
    expect(done).not.toContain("Sprint complete")
  })
  it("team: empty memory, no explainer, no Ask Kai", () => {
    const out = html(createElement(TeamScreen, { notes: [] }))
    expect(out).toContain("Nothing yet. Your team learns how you work as you ship tickets.")
    expect(out).not.toContain("Delete anything")
    expect(out).not.toContain("Ask Kai")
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
