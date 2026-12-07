import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import type { TicketFinale } from "@/lib/dashboard/ticket-finale"
import { pickTicketFinale, type TicketFinaleInput } from "@/lib/dashboard/ticket-finale"
import { pickNextStep } from "@/lib/dashboard/next-step"

const input = (over: Partial<TicketFinaleInput> = {}): TicketFinaleInput => ({
  ticket: { code: "SLOT-101", status: "done" },
  current: { code: "SLOT-102", status: "open" },
  sprintPosition: 1,
  sprintDone: false,
  ...over,
})

describe("pickTicketFinale", () => {
  it("a Done ticket with a current ticket -> its code and the current one", () => {
    expect(pickTicketFinale(input())).toEqual({ key: "next-ticket", done: "SLOT-101", next: "SLOT-102" })
  })

  it("an older Done ticket still leads to the current one", () => {
    const finale = pickTicketFinale(
      input({ ticket: { code: "SLOT-101", status: "done" }, current: { code: "SLOT-103", status: "in_progress" } })
    )
    expect(finale).toEqual({ key: "next-ticket", done: "SLOT-101", next: "SLOT-103" })
  })

  it("an older Done ticket while the current one is done too is not the last: the next open one is current", () => {
    expect(pickTicketFinale(input({ ticket: { code: "SLOT-102", status: "done" }, current: { code: "SLOT-103", status: "open" } }))).toEqual({
      key: "next-ticket",
      done: "SLOT-102",
      next: "SLOT-103",
    })
  })

  it("sprint done, no current ticket -> the retro step of Home", () => {
    const finale = pickTicketFinale(input({ sprintDone: true, current: { code: "SLOT-103", status: "done" } }))
    expect(finale).toEqual({ key: "retro", sprint: 1 })
    expect(finale).toEqual(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: { sprintPosition: 1, sprintDone: true, ticket: null } }))
  })

  it("both sprints done -> the same step as Home", () => {
    const finale = pickTicketFinale(input({ sprintDone: true, sprintPosition: 2, current: null }))
    expect(finale).toEqual({ key: "done" })
    expect(finale).toEqual(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: { sprintPosition: 2, sprintDone: true, ticket: null } }))
  })

  it("a ticket of sprint 1 while sprint 2 is active leads to the current ticket of sprint 2", () => {
    expect(pickTicketFinale(input({ ticket: { code: "SLOT-103", status: "done" }, current: { code: "SLOT-201", status: "open" }, sprintPosition: 2 }))).toEqual({
      key: "next-ticket",
      done: "SLOT-103",
      next: "SLOT-201",
    })
  })

  it.each(["locked", "open", "in_progress", "in_review"] as const)("no finale on a %s ticket", (status) => {
    expect(pickTicketFinale(input({ ticket: { code: "SLOT-102", status } }))).toBeNull()
    expect(pickTicketFinale(input({ ticket: { code: "SLOT-102", status }, sprintDone: true }))).toBeNull()
  })

  it("a ticket merged without passing tests stays open: no finale", () => {
    expect(pickTicketFinale(input({ ticket: { code: "SLOT-102", status: "in_progress" }, current: { code: "SLOT-102", status: "in_progress" } }))).toBeNull()
  })

  it("a locked current ticket is a data gap: no finale, no link to a closed ticket", () => {
    expect(pickTicketFinale(input({ current: { code: "SLOT-102", status: "locked" } }))).toBeNull()
  })

  it("no open ticket in an unfinished sprint is a data gap: no finale", () => {
    expect(pickTicketFinale(input({ current: null }))).toBeNull()
    expect(pickTicketFinale(input({ current: { code: "SLOT-103", status: "done" } }))).toBeNull()
  })
})

const ticketOf = (over: Partial<TicketItem>): TicketItem =>
  ({
    id: "tr1", user_id: "u1", sprint_run_id: "sr1", ticket_id: "t1", code: "SLOT-101", position: 1, status: "open",
    pr_number: null, head_sha: null, pr_branch: null, merged_head_sha: null, merged_pr_number: null, branch: null, read_at: "x",
    branch_pushed_at: null, pushed_at: null, attempts: 0, last_run_id: null, last_run_attempt: null, started_at: null, merged_at: null,
    tests_result: null, title: "T", type: "bugfix", description: "d", criteria: [], branchName: "slot-101-t", aiTip: null, mergedUnpassedPr: null,
    ...over,
  }) as TicketItem

const render = (finale?: TicketFinale | null, status: TicketItem["status"] = "done") =>
  renderToStaticMarkup(createElement(TicketScreen, { ticket: ticketOf({ status }), opensAfter: null, repo: "o/r", ticketPrefix: "SLOT", finale }))

describe("TicketScreen finale markup", () => {
  it("next ticket: line, link button to the current ticket, no step hint", () => {
    // An open ticket has a step hint: with the finale it must not be shown.
    const out = render({ key: "next-ticket", done: "SLOT-101", next: "SLOT-102" }, "open")
    expect(out).toContain("SLOT-101 is done.")
    expect(out).toMatch(/<a [^>]*href="\/app\/ticket\?ticket=SLOT-102"[^>]*>Next ticket (→|&#x2192;) SLOT-102/)
    expect(out).not.toContain("Create the ticket branch:")
  })

  it("sprint merged: line and a link to the retro", () => {
    const out = render({ key: "retro", sprint: 1 })
    expect(out).toContain("Sprint 1 is done.")
    expect(out).toMatch(/<a [^>]*href="\/app\/retro"[^>]*>Open retro/)
  })

  it("both sprints: line and a link to the repository", () => {
    const out = render({ key: "done" })
    expect(out).toContain("Both sprints are done.")
    expect(out).toMatch(/<a [^>]*href="https:\/\/github\.com\/o\/r"[^>]*>View your work/)
  })

  it("without finale: no block, the step hint stays", () => {
    const out = render(null, "open")
    expect(out).toContain("Create the ticket branch:")
    expect(out).not.toContain("is done.")
    expect(out).not.toContain("Next ticket")
    expect(out).not.toContain("Open retro")
  })
})
