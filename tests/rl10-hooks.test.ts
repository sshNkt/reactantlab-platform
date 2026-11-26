import { describe, expect, it, vi } from "vitest"
import { evMirrored as ev, fixture, greenRun, HEAD, openPull, pullPayload, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"
import type { PendingStandup, StandupWriter } from "@/lib/standup/ensure"
import { WORKING_STATUSES } from "@/lib/tickets/types"

type World = ReturnType<typeof world>

/** A standup writer over the in-memory ticket world: pending = tickets in work without a row. */
function writerFor(w: World) {
  const rows = new Set<string>()
  const writer: StandupWriter = {
    async listPending(sprintRunId) {
      return [...w.ticketRuns.values()]
        .filter((t) => t.sprint_run_id === sprintRunId && WORKING_STATUSES.includes(t.status) && (!rows.has(t.id) || !w.activity.some((a) => a.dedupe_key === `standup_posted:${t.id}`)))
        .map((t): PendingStandup => ({ ticketRunId: t.id, userId: t.user_id, sprintRunId, code: t.code, skeleton: { ana: "Hi {name}, {ticket}." }, login: "octo", hasStandup: rows.has(t.id) }))
    },
    async insert(r) {
      if (rows.has(r.ticketRunId)) return false
      rows.add(r.ticketRunId)
      return true
    },
    async addActivity(a) {
      return w.store.addActivity(a)
    },
  }
  return { writer, rows }
}

describe("standup snapshot at the places where a ticket opens", () => {
  it("the first ticket gets its standup when the sprint run starts", async () => {
    const w = world()
    const s = writerFor(w)
    w.deps.standups = s.writer
    await w.start()
    expect([...s.rows]).toEqual([w.byCode("SLOT-101").id])
    expect(w.activity.filter((a) => a.kind === "standup_posted")).toHaveLength(1)
    await w.start()
    expect(w.activity.filter((a) => a.kind === "standup_posted")).toHaveLength(1)
  })

  it("the next ticket gets one when the next webhook event arrives after the merge opened it, once", async () => {
    const w = world()
    const s = writerFor(w)
    w.deps.standups = s.writer
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    await w.store.settleSprint("sr1")
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
    await ev(w, "pull_request", "synchronize", pullPayload(5, "slot-102-free-slots", HEAD))
    expect(w.activity.filter((a) => a.kind === "standup_posted").map((a) => a.params.ticketCode)).toEqual(["SLOT-101", "SLOT-102"])
  })

  it("a failing writer does not fail the ticket loop", async () => {
    const w = world()
    w.deps.standups = { listPending: async () => Promise.reject(new Error("db down")), insert: async () => false, addActivity: async () => false }
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(w.start()).resolves.toBeUndefined()
    err.mockRestore()
    expect(w.ticketRuns.size).toBe(3)
  })
})

describe("red run hook", () => {
  async function ready() {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
    return w
  }
  it("is called for a counted red run, not for a green one", async () => {
    const w = await ready()
    const hook = vi.fn(async () => undefined)
    w.deps.onRedRun = hook
    w.artifacts.set(1, reportZip(withRun(fixture("failed.json"), 1)))
    await ev(w, "workflow_run", "completed", workflowPayload(1))
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith(w.byCode("SLOT-102").id, "u1")
    greenRun(w, "SLOT-102", HEAD, 2, 5)
    await ev(w, "workflow_run", "completed", workflowPayload(2))
    expect(hook).toHaveBeenCalledTimes(1)
  })
  it("a throwing hook does not undo the counted run", async () => {
    const w = await ready()
    w.deps.onRedRun = async () => {
      throw new Error("boom")
    }
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    w.artifacts.set(1, reportZip(withRun(fixture("failed.json"), 1)))
    await ev(w, "workflow_run", "completed", workflowPayload(1))
    err.mockRestore()
    expect(w.byCode("SLOT-102").attempts).toBe(1)
  })
})
