import { describe, expect, it } from "vitest"
import { pickNextStep, type RunStage } from "@/lib/dashboard/next-step"

describe("pickNextStep", () => {
  it("says access is not open for a waiting user without a run", () => {
    expect(pickNextStep({ accessStatus: "waiting", inviteStatus: null })).toBe("waiting")
  })

  it("offers to start the project for an active user without a finished run", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: null })).toBe("start")
  })

  it("asks to accept a pending invite", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "pending" })).toBe("accept-invite")
  })

  it("offers to resend an expired invite", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "expired" })).toBe("resend-invite")
  })

  it("shows the standup state by default once the invite is accepted", () => {
    expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted" })).toBe("standup")
  })

  it.each<RunStage>(["standup", "open-ticket", "see-results", "merge", "retro", "done"])(
    "passes the %s stage through for an accepted invite",
    (stage) => {
      expect(pickNextStep({ accessStatus: "active", inviteStatus: "accepted", stage })).toBe(stage)
    }
  )

  it("lets an existing run win over the access status", () => {
    expect(pickNextStep({ accessStatus: "waiting", inviteStatus: "pending" })).toBe("accept-invite")
  })
})
