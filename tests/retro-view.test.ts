import { describe, expect, it } from "vitest"
import { buildRetroView, retroAction, sprintDays, type RetroTicketInput } from "@/lib/retro/view"
import { pickNextStep } from "@/lib/dashboard/next-step"
import { repoUrlFromName } from "@/lib/projects/repo-url"

describe("sprintDays (calendar days UTC, both ends included)", () => {
  it("is 1 day when the sprint starts and ends on the same UTC day", () => {
    expect(sprintDays("2027-01-12T00:00:00Z", "2027-01-12T23:59:59Z")).toBe(1)
  })
  it("counts the next UTC day as 2 even a minute later", () => {
    expect(sprintDays("2027-01-12T23:59:00Z", "2027-01-13T00:01:00Z")).toBe(2)
  })
  it("is 2 for 24h+ across one midnight and 3 across two", () => {
    expect(sprintDays("2027-01-12T10:00:00Z", "2027-01-13T09:00:00Z")).toBe(2)
    expect(sprintDays("2027-01-12T10:00:00Z", "2027-01-14T01:00:00Z")).toBe(3)
  })
  it("uses UTC, not the local zone (offset timestamps)", () => {
    // 2027-01-13T01:00+03:00 is 2027-01-12T22:00Z
    expect(sprintDays("2027-01-12T20:00:00Z", "2027-01-13T01:00:00+03:00")).toBe(1)
  })
  it("never goes below 1 if the dates are reversed", () => {
    expect(sprintDays("2027-01-14T00:00:00Z", "2027-01-12T00:00:00Z")).toBe(1)
  })
  it("counts across a month boundary", () => {
    expect(sprintDays("2027-01-31T12:00:00Z", "2027-02-02T12:00:00Z")).toBe(3)
  })
})

const t = (code: string, position: number, attempts: number, merged_at: string | null, status = "done"): RetroTicketInput => ({ code, position, status, attempts, merged_at })
const base = { sprintPosition: 1, title: "First booking, end to end", startedAt: "2027-01-12T09:00:00Z", completedAt: "2027-01-14T09:00:00Z", questions: 0 }

describe("buildRetroView", () => {
  it("counts closed tickets and the sum of attempts", () => {
    const view = buildRetroView({ ...base, tickets: [t("SLOT-101", 1, 1, "2027-01-12T10:00:00Z"), t("SLOT-102", 2, 3, "2027-01-13T10:00:00Z"), t("SLOT-103", 3, 2, "2027-01-14T09:00:00Z")] })
    expect(view.tiles).toEqual({ closed: 3, tries: 6, questions: 0 })
    expect(view).toMatchObject({ sprint: 1, name: "First booking, end to end", date: base.completedAt, days: 3 })
  })
  it("lists the timeline by merge time with Day = order of closing", () => {
    const view = buildRetroView({ ...base, tickets: [t("SLOT-103", 3, 2, "2027-01-12T11:00:00Z"), t("SLOT-101", 1, 1, "2027-01-14T09:00:00Z"), t("SLOT-102", 2, 4, "2027-01-13T10:00:00Z")] })
    expect(view.timeline).toEqual([
      { day: 1, ticket: "SLOT-103", tries: 2 },
      { day: 2, ticket: "SLOT-102", tries: 4 },
      { day: 3, ticket: "SLOT-101", tries: 1 },
    ])
  })
  it("puts a ticket without merged_at last, by position", () => {
    const view = buildRetroView({ ...base, tickets: [t("SLOT-102", 2, 1, null), t("SLOT-101", 1, 1, "2027-01-12T10:00:00Z"), t("SLOT-103", 3, 1, null)] })
    expect(view.timeline.map((x) => x.ticket)).toEqual(["SLOT-101", "SLOT-102", "SLOT-103"])
  })
  it("ignores tickets that are not done in the tiles and the timeline", () => {
    const view = buildRetroView({ ...base, tickets: [t("SLOT-101", 1, 1, "2027-01-12T10:00:00Z"), t("SLOT-102", 2, 0, null, "open")] })
    expect(view.tiles.closed).toBe(1)
    expect(view.timeline).toHaveLength(1)
  })
  it("takes the questions tile from the input and keeps remarks out of the view", () => {
    const view = buildRetroView({ ...base, questions: 7, tickets: [] })
    expect(view.tiles).toEqual({ closed: 0, tries: 0, questions: 7 })
    expect(view).not.toHaveProperty("remarks")
    expect(view).not.toHaveProperty("workOnNext")
  })
})

describe("retroAction and next step 10", () => {
  it("offers Start Sprint 2 after sprint 1", () => {
    expect(retroAction(1, "https://github.com/o/r")).toEqual({ kind: "start-sprint" })
  })
  it("offers View your work (the repository) after the last sprint", () => {
    expect(retroAction(2, "https://github.com/o/r")).toEqual({ kind: "view-work", repoUrl: "https://github.com/o/r" })
    expect(retroAction(2, null)).toEqual({ kind: "view-work", repoUrl: null })
  })
  it("next step 10 is 'done' after sprint 2 and its link is the repository", () => {
    const step = pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: { sprintPosition: 2, sprintDone: true, ticket: null } })
    expect(step).toEqual({ key: "done" })
    expect(repoUrlFromName("reactantlab-dev/slotly-ab12")).toBe("https://github.com/reactantlab-dev/slotly-ab12")
    expect(repoUrlFromName("bad name/../x")).toBeNull()
  })
  it("next step 9 after sprint 1 opens the retro", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress: { sprintPosition: 1, sprintDone: true, ticket: null } })).toEqual({ key: "retro", sprint: 1 })
  })
})
