import { describe, expect, it } from "vitest"
import { pickNextStep, type SprintProgress } from "@/lib/dashboard/next-step"

const accepted = (progress: SprintProgress | null) => pickNextStep({ accessStatus: "active", inviteStatus: "accepted", progress })
const working = (over: Partial<NonNullable<SprintProgress["ticket"]>> = {}): SprintProgress => ({
  sprintPosition: 1,
  sprintDone: false,
  ticket: { code: "SLOT-102", tests: null, passed: 0, total: 0, ...over },
})

describe("pickNextStep", () => {
  it("says access is not open for a waiting user without a run", () => {
    expect(pickNextStep({ accessStatus: "waiting", inviteStatus: null })).toEqual({ key: "waiting" })
  })

  it("offers to start the project for an active user without a finished run", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: null })).toEqual({ key: "start" })
  })

  it("asks to accept a pending invite and offers to resend an expired one", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "pending" })).toEqual({ key: "accept-invite" })
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "expired" })).toEqual({ key: "resend-invite" })
  })

  it("lets an existing run win over the access status", () => {
    expect(pickNextStep({ accessStatus: "waiting", inviteStatus: "pending" })).toEqual({ key: "accept-invite" })
  })

  it("continues the ticket in work when there is no PR", () => {
    expect(accepted(working())).toEqual({ key: "open-ticket", code: "SLOT-102" })
  })

  it("maps every state of a ticket with a PR", () => {
    expect(accepted(working({ tests: "running" }))).toEqual({ key: "tests-running", code: "SLOT-102" })
    expect(accepted(working({ tests: "passed", passed: 3, total: 3 }))).toEqual({ key: "tests-passed", code: "SLOT-102" })
    expect(accepted(working({ tests: "passed", approved: true, pr: 4 }))).toEqual({ key: "approved", code: "SLOT-102", pr: 4 })
    expect(accepted(working({ tests: "error" }))).toEqual({ key: "tests-error", code: "SLOT-102" })
    expect(accepted(working({ tests: "error", blocked: true }))).toEqual({ key: "tests-blocked", code: "SLOT-102", reason: "tests_or_ci_modified" })
  })

  it("an approve or a gave-up review does not change anything unless the tests are green", () => {
    expect(accepted(working({ tests: "running", approved: true }))).toEqual({ key: "tests-running", code: "SLOT-102" })
    expect(accepted(working({ tests: "failed", passed: 1, total: 3, approved: true })).key).toBe("see-results")
    expect(accepted(working({ tests: "failed", passed: 1, total: 3, reviewGaveUp: true })).key).toBe("see-results")
  })

  it("state 8: green tests and an approve of the bot -> approved with the PR; the approve wins over gave-up", () => {
    expect(accepted(working({ tests: "passed", approved: true, pr: 7, reviewGaveUp: true }))).toEqual({ key: "approved", code: "SLOT-102", pr: 7 })
    expect(accepted(working({ tests: "passed", approved: true }))).toEqual({ key: "approved", code: "SLOT-102", pr: null })
  })

  it("a review that gave up -> its own text (Open ticket)", () => {
    expect(accepted(working({ tests: "passed", reviewGaveUp: true }))).toEqual({ key: "review-gave-up", code: "SLOT-102" })
  })

  it("reports red tests as failed of total", () => {
    expect(accepted(working({ tests: "failed", passed: 1, total: 3 }))).toEqual({ key: "see-results", code: "SLOT-102", failed: 2, total: 3 })
  })

  it("shows neither the standup nor the approve state without those signals", () => {
    const keys = [accepted(working()), accepted(working({ tests: "passed", passed: 3, total: 3 }))].map((s) => s.key)
    expect(keys).not.toContain("standup")
    expect(keys).not.toContain("approved")
  })

  it("opens the retro when sprint 1 is done and shows the end after the last sprint", () => {
    expect(accepted({ sprintPosition: 1, sprintDone: true, ticket: null })).toEqual({ key: "retro", sprint: 1 })
    expect(accepted({ sprintPosition: 2, sprintDone: true, ticket: null })).toEqual({ key: "done" })
  })

  it("shows nothing when an accepted run has no ticket data", () => {
    expect(accepted(null)).toEqual({ key: "none" })
    expect(accepted({ sprintPosition: 1, sprintDone: false, ticket: null })).toEqual({ key: "none" })
  })
})
