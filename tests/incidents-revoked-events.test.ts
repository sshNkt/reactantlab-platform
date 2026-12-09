import { afterEach, describe, expect, it, vi } from "vitest"
import type { TicketDeps } from "@/lib/tickets/deps"
import { runReview } from "@/lib/reviews/worker"
import { fakeReviewDeps, memoryReviewStore, seedPending } from "./stubs/review-world"

const mocks = vi.hoisted(() => ({
  grade: vi.fn(async () => undefined),
  kai: vi.fn(async () => undefined),
  standups: vi.fn(async () => undefined),
}))
vi.mock("@/lib/tickets/grade", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/tickets/grade")>()), processGradeRunEvent: mocks.grade }))
vi.mock("@/lib/tickets/kai-pr", () => ({ ensureKaiPulls: mocks.kai }))
vi.mock("@/lib/tickets/standups", () => ({ ensureStandupsSafe: mocks.standups }))
vi.mock("@/lib/tickets/loop", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/tickets/loop")>()), loadLoop: async (_d: unknown, run: unknown) => ({ run, tickets: [] }) }))

import { handleTicketEvent } from "@/lib/tickets/handle-event"

afterEach(() => vi.clearAllMocks())

const payload = {
  action: "completed",
  repository: { id: 900, full_name: "org/slotly-a" },
  workflow_run: { id: 7, path: ".github/workflows/grade.yml", event: "pull_request", head_sha: "abc", head_repository: { id: 900 }, conclusion: "success", run_attempt: 1 },
}
const depsFor = (revoked: boolean) => {
  const reviews = { onGradeCounted: vi.fn(), ensureForTicket: vi.fn() }
  const kai = { github: {}, loadFiles: vi.fn(), bot: vi.fn() }
  const run = { id: "r1", user_id: "ua", repo_id: 900, completed_at: null, access_revoked_at: revoked ? "2027-01-12T00:00:00Z" : null }
  const deps = { store: { findActiveSprintRun: vi.fn(async () => run) }, gh: {}, reviews, kai } as unknown as TicketDeps
  return { deps, reviews, kai }
}

describe("a marked repository: events (RL-17, B2)", () => {
  it("a grade run of a marked repository is still counted, but without the review hook and Kai, and no Kai PR is opened", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    const { deps, reviews, kai } = depsFor(true)
    await handleTicketEvent(deps, "workflow_run", "completed", payload)
    expect(mocks.grade).toHaveBeenCalledTimes(1)
    const passed = (mocks.grade.mock.calls[0] as unknown as [TicketDeps])[0]
    expect(passed.reviews).toBeUndefined()
    expect(passed.kai).toBeUndefined()
    expect(mocks.kai).not.toHaveBeenCalled()
    expect(reviews.onGradeCounted).not.toHaveBeenCalled()
    expect(kai.github).toBeDefined()
  })

  it("an unmarked repository is handled as before: the hooks and the Kai step are there", async () => {
    const { deps, reviews, kai } = depsFor(false)
    await handleTicketEvent(deps, "workflow_run", "completed", payload)
    const passed = (mocks.grade.mock.calls[0] as unknown as [TicketDeps])[0]
    expect(passed.reviews).toBe(reviews)
    expect(passed.kai).toBe(kai)
    expect(mocks.kai).toHaveBeenCalledTimes(1)
  })
})

describe("a marked repository: the review worker (RL-17, B2)", () => {
  it("a pending review of a marked repository is closed without a diff, an AI call or an approve", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m, {}, { accessRevoked: true })
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).not.toHaveBeenCalled()
    expect(f.calls.getDiff).toBe(0)
    expect(f.calls.getPull).toBe(0)
    expect(f.calls.approve).toHaveLength(0)
    expect(m.rows.get(id)).toMatchObject({ status: "done", close_reason: "stale" })
  })

  it("the same review of an unmarked repository runs the AI", async () => {
    const m = memoryReviewStore()
    const id = await seedPending(m)
    const f = fakeReviewDeps(m)
    await runReview(id, f.deps)
    expect(f.ai).toHaveBeenCalled()
  })
})
