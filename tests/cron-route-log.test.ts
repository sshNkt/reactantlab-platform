import { afterEach, describe, expect, it, vi } from "vitest"
import { DbError, logAndContinue } from "@/lib/tickets/errors"

const captured = vi.hoisted(() => ({ opts: null as null | { whilePaused: () => Promise<void>; sweep: () => Promise<unknown> } }))
const deletion = vi.hoisted(() => vi.fn())
const incidents = vi.hoisted(() => vi.fn())

vi.mock("next/server", () => ({ after: () => undefined }))
vi.mock("@/lib/account/server", () => ({ runDeletionSweep: deletion }))
vi.mock("@/lib/incidents/server", () => ({ runIncidentSweep: incidents, runRevokeSweep: async () => null }))
vi.mock("@/lib/tickets/cron", () => ({
  handleCron: async (_r: Request, opts: { whilePaused: () => Promise<void>; sweep: () => Promise<unknown> }) => {
    captured.opts = opts
    return new Response(null, { status: 202 })
  },
}))
vi.mock("@/lib/tickets/cron-budget", () => ({ hasTimeForReviewDrain: () => false }))
vi.mock("@/lib/tickets/reconcile-all", () => ({ reconcileAll: async () => ({}) }))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: async () => ({}) }))
vi.mock("@/lib/github/rate-pause-store", () => ({ serverRatePause: () => ({ isPaused: async () => false }) }))
vi.mock("@/lib/tickets/github-api", () => ({ createGradeGithub: () => ({}) }))
vi.mock("@/lib/chat/hooks", () => ({ createRl10Deps: () => ({}) }))
vi.mock("@/lib/reviews/drain", () => ({ drainPendingReviews: async () => undefined }))
vi.mock("@/lib/reviews/deps", () => ({ createReviewRecorder: () => ({}), createReviewWorkerDeps: () => ({}) }))
vi.mock("@/lib/tickets/kai-deps", () => ({ createKaiDeps: () => ({}) }))
vi.mock("@/lib/tickets/supabase-store", () => ({ createSupabaseTicketStore: () => ({}) }))

afterEach(() => vi.restoreAllMocks())

describe("cron route: a failed deletion sweep", () => {
  it("while paused: logged with a code only, and the incident step still runs", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    deletion.mockRejectedValue(new DbError("users select", "secret detail student-a", "57014"))
    incidents.mockResolvedValue(null)
    const { POST } = await import("@/app/api/cron/reconcile/route")
    await POST(new Request("http://localhost/api/cron/reconcile", { method: "POST" }))
    await captured.opts?.whilePaused()
    expect(incidents).toHaveBeenCalledTimes(1)
    const logged = err.mock.calls.flat().join(" ")
    expect(logged).toContain("deletion sweep failed")
    expect(logged).toContain("code=57014")
    expect(logged).not.toMatch(/secret|student-a/)
  })

  it("in the sweep: same log, the next step still runs", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    incidents.mockClear()
    deletion.mockRejectedValue(new Error("boom with detail"))
    const { POST } = await import("@/app/api/cron/reconcile/route")
    await POST(new Request("http://localhost/api/cron/reconcile", { method: "POST" }))
    await captured.opts?.sweep()
    expect(incidents).toHaveBeenCalledTimes(1)
    expect(err.mock.calls.flat().join(" ")).not.toContain("boom with detail")
  })

  it("logAndContinue returns undefined", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    expect(logAndContinue("x", "cron")(new Error("e"))).toBeUndefined()
  })
})
