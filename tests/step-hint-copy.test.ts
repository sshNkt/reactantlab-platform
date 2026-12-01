import { describe, expect, it } from "vitest"
import { dashboardCopy } from "@/lib/copy"
import { stepHint } from "@/lib/dashboard/step-hint"

describe("stepHint", () => {
  it("uses the ticket's own branch in the commands", () => {
    expect(stepHint("branch", "slot-102-free-slots")).toEqual({ text: "Create the ticket branch:", command: "git checkout -b slot-102-free-slots" })
    expect(stepHint("push", "slot-102-free-slots")).toEqual({ text: "Push your branch:", command: "git push -u origin slot-102-free-slots" })
  })
  it("has text-only hints for PR, Tests and Merge, and none for Read or no current step", () => {
    expect(stepHint("pr", "b")).toEqual({ text: "Open a pull request for your branch on GitHub." })
    expect(stepHint("tests", "b")).toEqual({ text: "Tests run on every push. Results show up here." })
    expect(stepHint("merge", "b")).toEqual({ text: "Tests passed. Merge the pull request on GitHub." })
    expect(stepHint("read", "b")).toBeUndefined()
    expect(stepHint(null, "b")).toBeUndefined()
  })
})

describe("approved texts (ТЗ, Дополнения P6, вторая порция)", () => {
  const { nextStep, ticket } = dashboardCopy
  it("put the ticket code into the lines", () => {
    expect(nextStep.testsRunning("SLOT-103")).toBe("Tests are running on SLOT-103.")
    expect(nextStep.testsPassed("SLOT-103")).toBe("SLOT-103 passed the tests.")
    expect(nextStep.approved("SLOT-103")).toBe("Ana approved SLOT-103. You can merge.")
    expect(nextStep.testsDidntRun("SLOT-103")).toBe("Tests didn't run on SLOT-103.")
    expect(nextStep.testsBlocked.tests_or_ci_modified).toBe("The tests didn't count: this pull request changes test or CI files. Restore them and push again.")
    expect(ticket.prState).toEqual({ open: "Open", merged: "Merged" })
  })
})
