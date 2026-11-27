import { describe, expect, it, vi } from "vitest"
import type { MemoryStore } from "@/lib/memory/ensure"
import { processMergedGradeRun } from "@/lib/tickets/grade"
import { reconcile } from "@/lib/tickets/reconcile"
import { evMirrored as ev, greenRun, HEAD, openPull, passReport, pullPayload, pushPayload, workflowPayload, fixture, reportZip, withRun, world } from "./stubs/ticket-world"

/** A memory store that only counts the recomputes: ensureMemorySafe(deps.memory) reads the history first. */
const spyMemory = () => {
  const loadHistory = vi.fn(async () => ({ tickets: [], block: null }))
  const memory: MemoryStore = { loadHistory, listAll: async () => [], upsert: async () => "inserted" }
  return { memory, loadHistory }
}
const MERGED = { merged: true, merged_at: "2027-01-12T10:00:00Z" }

describe("the memory is recomputed where a ticket closes", () => {
  it("merge: when the ticket is done, and again on already_done (a repeat heals a failed write)", async () => {
    const w = world()
    await w.start()
    const spy = spyMemory()
    w.deps.memory = spy.memory
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-work", "sha-1"))
    passReport(w, "SLOT-101", "sha-1", 901)
    const closed = pullPayload(1, "slot-101-work", "sha-1", "Work", MERGED)
    await ev(w, "pull_request", "closed", closed)
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(spy.loadHistory).toHaveBeenCalledTimes(1)
    await ev(w, "pull_request", "closed", closed) // redelivery: already_done
    expect(spy.loadHistory).toHaveBeenCalledTimes(2)
  })

  it("merge without passing tests (the ticket stays in work): no recompute", async () => {
    const w = world()
    await w.start()
    const spy = spyMemory()
    w.deps.memory = spy.memory
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-work", "sha-1"))
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-work", "sha-1", "Work", MERGED))
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
    expect(spy.loadHistory).not.toHaveBeenCalled()
  })

  it("a late pass that closes the ticket (processMergedGradeRun)", async () => {
    const w = world()
    await w.start()
    const spy = spyMemory()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD))
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-services-page", HEAD, "Work", MERGED))
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: MERGED.merged_at }))
    greenRun(w, "SLOT-101", HEAD, 70)
    w.deps.memory = spy.memory
    const merges = await w.store.listUnpassedMerges("sr1")
    const loop = { run: w.sprintRuns.get("sr1")!, repo: { owner: "org", name: "slotly-octo" }, repoUrl: "https://github.com/org/slotly-octo", tickets: [] }
    const run = { id: 70, attempt: 1, headSha: HEAD, headBranch: "slot-101-services-page", path: ".github/workflows/grade.yml", event: "pull_request", headRepoId: 900, url: null, completedAt: null }
    expect(await processMergedGradeRun(w.deps, loop, merges[0], run)).toBe("counted")
    expect(spy.loadHistory).toHaveBeenCalledTimes(1)
  })

  it("a blocked grade run (tests or CI changed), not a plain red one", async () => {
    const w = world({ files: { 5: ["src/a.ts", "tests/api/slot-102.test.ts"] } })
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
    const spy = spyMemory()
    w.deps.memory = spy.memory
    w.artifacts.set(8, reportZip(withRun(fixture("failed.json"), 8)))
    await ev(w, "workflow_run", "completed", workflowPayload(8))
    expect(w.byCode("SLOT-102").tests_result).toMatchObject({ block_reason: "tests_or_ci_modified" })
    expect(spy.loadHistory).toHaveBeenCalledTimes(1)
  })

  it("reconcile", async () => {
    const w = world()
    await w.start()
    await ev(w, "push", null, pushPayload("slot-101-fix"))
    w.pulls.set(1, openPull(1))
    const spy = spyMemory()
    w.deps.memory = spy.memory
    expect(await reconcile(w.deps, "u1")).toEqual({ ran: true })
    expect(spy.loadHistory).toHaveBeenCalledTimes(1)
  })

  it("a failing memory never breaks the loop", async () => {
    const w = world()
    await w.start()
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    w.deps.memory = { loadHistory: async () => Promise.reject(new Error("db")), listAll: async () => [], upsert: async () => "inserted" }
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-work", "sha-1"))
    passReport(w, "SLOT-101", "sha-1", 901)
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-work", "sha-1", "Work", MERGED))
    expect(w.byCode("SLOT-101").status).toBe("done")
  })
})
