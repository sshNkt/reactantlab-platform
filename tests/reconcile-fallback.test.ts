import { beforeEach, describe, expect, it, vi } from "vitest"
import { POLL_INTERVAL_MS, POLL_MAX_MS, RECONCILE_EVERY_MS, nextReconcileAnchor, pollDecision, reconcileDue, reconcileDueIn } from "@/lib/dashboard/poll-plan"

const getUser = vi.hoisted(() => vi.fn())
const reconcileForScreen = vi.hoisted(() => vi.fn())
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { deletion_started_at: null }, error: null }) }) }) }) }) }))
vi.mock("@/lib/dashboard/load-sprint", () => ({ reconcileForScreen }))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: vi.fn(), getOrg: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

/** Mirrors the client loop: a check every POLL_INTERVAL_MS, the call when due. Returns the elapsed seconds of each call. */
function simulate(opts: { visible?: boolean; waitingUntilMs?: number; totalMs: number }): number[] {
  const calls: number[] = []
  let last = 0
  for (let t = POLL_INTERVAL_MS; t <= opts.totalMs; t += POLL_INTERVAL_MS) {
    const waiting = t < (opts.waitingUntilMs ?? Infinity)
    if (reconcileDue({ visible: opts.visible ?? true, waiting, elapsedMs: t, sinceLastMs: t - last })) {
      calls.push(Math.round(t / 1000))
      last = t
    }
  }
  return calls
}

describe("reconcileDue", () => {
  it("does not fire before 90 s, fires at 90 s", () => {
    expect(reconcileDue({ visible: true, waiting: true, elapsedMs: RECONCILE_EVERY_MS - 1, sinceLastMs: RECONCILE_EVERY_MS - 1 })).toBe(false)
    expect(reconcileDue({ visible: true, waiting: true, elapsedMs: RECONCILE_EVERY_MS, sinceLastMs: RECONCILE_EVERY_MS })).toBe(true)
  })
  it("repeats about every 90 s while waiting", () => {
    const calls = simulate({ totalMs: 400_000 })
    expect(calls.length).toBe(4)
    expect(calls[0]).toBeGreaterThanOrEqual(90)
    expect(calls[0]).toBeLessThan(98)
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i] - calls[i - 1]).toBeGreaterThanOrEqual(90)
      expect(calls[i] - calls[i - 1]).toBeLessThan(98)
    }
  })
  it("does not fire after waiting turned false", () => {
    expect(reconcileDue({ visible: true, waiting: false, elapsedMs: 200_000, sinceLastMs: 200_000 })).toBe(false)
    expect(Math.max(0, ...simulate({ totalMs: 400_000, waitingUntilMs: 100_000 }))).toBeLessThan(100)
  })
  it("does not fire after the 15 minute stop", () => {
    expect(reconcileDue({ visible: true, waiting: true, elapsedMs: POLL_MAX_MS, sinceLastMs: 500_000 })).toBe(false)
    expect(Math.max(...simulate({ totalMs: POLL_MAX_MS + 300_000 }))).toBeLessThan(POLL_MAX_MS / 1000)
  })
  it("does not fire in a background tab", () => {
    expect(reconcileDue({ visible: false, waiting: true, elapsedMs: 200_000, sinceLastMs: 200_000 })).toBe(false)
    expect(simulate({ totalMs: 400_000, visible: false })).toEqual([])
  })
})

describe("RL-55: waiting for the merge never plans a reconcile", () => {
  it("no call to GitHub in 15 minutes of the merge mode, while the polling itself keeps going until the limit", () => {
    let calls = 0
    let polls = 0
    for (let t = POLL_INTERVAL_MS; t <= POLL_MAX_MS + 60_000; t += POLL_INTERVAL_MS) {
      if (pollDecision({ visible: true, waiting: true, elapsedMs: t }) === "poll") polls++
      if (reconcileDueIn("merge", { visible: true, elapsedMs: t, sinceLastMs: t })) calls++
    }
    expect(calls).toBe(0)
    expect(polls).toBeGreaterThan(100)
  })
  it("the result mode keeps its reconcile: the same as before", () => {
    expect(reconcileDueIn("result", { visible: true, elapsedMs: RECONCILE_EVERY_MS, sinceLastMs: RECONCILE_EVERY_MS })).toBe(true)
    expect(reconcileDueIn("result", { visible: false, elapsedMs: RECONCILE_EVERY_MS, sinceLastMs: RECONCILE_EVERY_MS })).toBe(false)
    expect(reconcileDueIn("result", { visible: true, elapsedMs: POLL_MAX_MS, sinceLastMs: 500_000 })).toBe(false)
  })
})

describe("reconcile anchor across loop restarts", () => {
  it("is set at the start of the wait, kept while waiting, cleared when not waiting", () => {
    expect(nextReconcileAnchor(null, 1000, true)).toBe(1000)
    expect(nextReconcileAnchor(1000, 31_000, true)).toBe(1000)
    expect(nextReconcileAnchor(1000, 31_000, false)).toBeNull()
  })
  it("restarts of the loop every 30 s do not postpone the call past ~90 s from the start", () => {
    let anchor: number | null = null
    let firedAt: number | null = null
    // Each restart re-runs the effect (anchor kept) and begins a fresh 7 s tick phase.
    for (let restart = 0; restart < 5 && firedAt === null; restart++) {
      const loopStart = restart * 30_000
      anchor = nextReconcileAnchor(anchor, loopStart, true)
      for (let t = POLL_INTERVAL_MS; t < 30_000 && firedAt === null; t += POLL_INTERVAL_MS) {
        const now = loopStart + t
        if (reconcileDue({ visible: true, waiting: true, elapsedMs: t, sinceLastMs: now - (anchor ?? now) })) firedAt = now
      }
    }
    expect(firedAt).not.toBeNull()
    expect(firedAt!).toBeGreaterThanOrEqual(RECONCILE_EVERY_MS)
    expect(firedAt!).toBeLessThanOrEqual(RECONCILE_EVERY_MS + POLL_INTERVAL_MS)
  })
})

describe("reconcileTicketNow", () => {
  beforeEach(() => {
    getUser.mockReset()
    reconcileForScreen.mockReset()
  })

  it("does not reconcile without a session", async () => {
    getUser.mockResolvedValue({ data: { user: null } })
    const { reconcileTicketNow } = await import("@/app/app/actions")
    expect(await reconcileTicketNow()).toEqual({ ok: false })
    expect(reconcileForScreen).not.toHaveBeenCalled()
  })

  it("goes through reconcileForScreen with the session user id", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } })
    reconcileForScreen.mockResolvedValue(undefined)
    const { reconcileTicketNow } = await import("@/app/app/actions")
    expect(await reconcileTicketNow()).toEqual({ ok: true })
    expect(reconcileForScreen).toHaveBeenCalledExactlyOnceWith("u1")
  })

  it("returns ok false when the reconcile throws", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } })
    reconcileForScreen.mockRejectedValue(new Error("boom"))
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    const { reconcileTicketNow } = await import("@/app/app/actions")
    expect(await reconcileTicketNow()).toEqual({ ok: false })
    spy.mockRestore()
  })
})
