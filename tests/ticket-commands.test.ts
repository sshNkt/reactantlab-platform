import { describe, expect, it } from "vitest"
import { ticketCommands } from "@/lib/dashboard/ticket-commands"

const url = "https://github.com/org/slotly-x"
describe("ticketCommands", () => {
  it("code_review: fetch and switch to Kai's branch instead of creating one", () => {
    expect(ticketCommands("code_review", "kai/cancel-booking", url)).toEqual([
      { id: "clone", command: "git clone https://github.com/org/slotly-x.git" },
      { id: "checkout", command: "git fetch origin && git switch kai/cancel-booking" },
      { id: "push", command: "git push -u origin kai/cancel-booking" },
    ])
  })
  it("other types: unchanged", () => {
    for (const type of ["feature", "bugfix"]) {
      expect(ticketCommands(type, "slot-102-free-slots", url).map((c) => c.command)).toEqual([
        "git clone https://github.com/org/slotly-x.git",
        "git checkout -b slot-102-free-slots",
        "git push -u origin slot-102-free-slots",
      ])
    }
  })
  it("no clone line without a repository", () => {
    expect(ticketCommands("feature", "b", null).map((c) => c.id)).toEqual(["checkout", "push"])
  })
})
