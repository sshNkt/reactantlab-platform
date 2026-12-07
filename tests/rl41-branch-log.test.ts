import { afterEach, describe, expect, it, vi } from "vitest"
import { ev, HEAD, openPull, pullPayload, world } from "./stubs/ticket-world"

const BRANCH = "slot-101-services-page"
const SECRET_BASE = "base-of-student-jdoe"

afterEach(() => vi.restoreAllMocks())

describe("the base branch name of a student is not logged (RL-41)", () => {
  it("a PR into another branch and a PR moved to another base log the fact, not the name", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const w = world()
    await w.start()
    w.pulls.set(2, openPull(2, { headRef: "slot-102-x", headSha: HEAD, baseRef: SECRET_BASE }))
    await ev(w, "pull_request", "opened", pullPayload(2, "slot-102-x", HEAD, "Work"))
    w.pulls.set(1, openPull(1, { headRef: BRANCH, headSha: HEAD }))
    await ev(w, "pull_request", "opened", pullPayload(1, BRANCH, HEAD, "Work"))
    w.pulls.set(1, openPull(1, { headRef: BRANCH, headSha: HEAD, baseRef: SECRET_BASE }))
    await ev(w, "pull_request", "synchronize", pullPayload(1, BRANCH, HEAD, "Work"))
    w.pulls.set(1, openPull(1, { headRef: BRANCH, headSha: HEAD, baseRef: SECRET_BASE, state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    await ev(w, "pull_request", "closed", pullPayload(1, BRANCH, HEAD, "Work"))
    const lines = info.mock.calls.map((c) => String(c[0]))
    expect(lines.some((l) => l.includes("base is"))).toBe(true)
    expect(lines.join("\n")).not.toContain(SECRET_BASE)
  })
})
