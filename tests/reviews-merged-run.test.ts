import { describe, expect, it } from "vitest"
import { processMergedGradeRun } from "@/lib/tickets/grade"
import { createReviewHooks } from "@/lib/reviews/on-grade"
import { memoryReviewStore } from "./stubs/review-world"
import { evMirrored as ev, greenRun, HEAD, openPull, pullPayload, world } from "./stubs/ticket-world"

describe("a late pass of a merged PR", () => {
  it("closes the ticket but does not create a review (the PR is already merged, nothing to approve)", async () => {
    const w = world()
    await w.start()
    const m = memoryReviewStore()
    w.deps.reviews = createReviewHooks({ store: m.store })
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD))
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-services-page", HEAD, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 70)
    const merges = await w.store.listUnpassedMerges("sr1")
    const loop = { run: w.sprintRuns.get("sr1")!, repo: { owner: "org", name: "slotly-octo" }, repoUrl: "https://github.com/org/slotly-octo", tickets: [] }
    const run = { id: 70, attempt: 1, headSha: HEAD, headBranch: "slot-101-services-page", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null }
    expect(await processMergedGradeRun(w.deps, loop, merges[0], run)).toBe("counted")
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(m.rows.size).toBe(0)
  })
})
