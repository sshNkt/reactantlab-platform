import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import { createReviewHooks } from "@/lib/reviews/on-grade"
import { reconcile } from "@/lib/tickets/reconcile"
import type { TicketDeps } from "@/lib/tickets/deps"
import { claimRows } from "./stubs/claim-rows"
import { memoryReviewStore } from "./stubs/review-world"
import { evMirrored as ev, openPull, passReport, pullPayload, world } from "./stubs/ticket-world"

describe("reconcile records the review of a result that has none", () => {
  it("creates the pending record once for a ticket in work whose result is at its current head, and survives a failing store", async () => {
    const w = world()
    await w.start()
    w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
    w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
    w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
    await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots"))
    const t = w.byCode("SLOT-102")
    passReport(w, "SLOT-102", t.head_sha as string, 900, 5)
    const m = memoryReviewStore()
    w.deps.reviews = createReviewHooks({ store: m.store })
    expect(await reconcile(w.deps, "u1")).toMatchObject({ ran: true })
    expect([...m.rows.values()]).toHaveLength(1)
    expect([...m.rows.values()][0]).toMatchObject({ ticket_run_id: t.id, status: "pending", verdict: "approve" })
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(m.rows.size).toBe(1)

    // an error in the hook does not break the reconcile
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    w.deps.reviews = {
      onGradeCounted: async () => undefined,
      ensureForTicket: async () => {
        throw new Error("boom")
      },
    }
    w.clock.now += 61_000
    expect(await reconcile(w.deps, "u1")).toMatchObject({ ran: true })
    err.mockRestore()
  })
})

describe("webhook starts the review workers after the delivery is processed", () => {
  const SECRET = "s"
  const request = (id: string) => {
    const body = JSON.stringify({ action: "completed", repository: { id: 900, full_name: "org/repo" }, workflow_run: { id: 1, path: "other.yml" } })
    return new Request("http://localhost/api/github/webhook", {
      method: "POST",
      body,
      headers: { "x-github-event": "workflow_run", "x-github-delivery": id, "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") },
    })
  }
  const setup = (find: () => Promise<null>) => {
    const { rows, methods } = claimRows()
    const store: EventStore = { ...methods, hasLiveRunForRepo: async () => true, findRunsByRepoId: async () => [], getGithubId: async () => 1, markInviteAccepted: async () => undefined }
    const order: string[] = []
    const markProcessed = methods.markProcessed
    store.markProcessed = async (...a) => {
      order.push("processed")
      return markProcessed(...a)
    }
    const tickets = (): TicketDeps => ({ store: { findActiveSprintRun: find } as never, gh: {} as never })
    const deferred: Array<() => Promise<void>> = []
    return { rows, store, tickets, deferred, order, defer: (task: () => Promise<void>) => void deferred.push(task) }
  }

  it("calls afterProcessed after markProcessed, not on a failed delivery, and a throwing callback does not fail the delivery", async () => {
    const s = setup(async () => null)
    const after = vi.fn(() => void s.order.push("after"))
    await handleWebhook(request("a1"), { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer, afterProcessed: after })
    expect(after).not.toHaveBeenCalled()
    await s.deferred[0]()
    expect(s.order).toEqual(["processed", "after"])

    const bad = setup(async () => null)
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await handleWebhook(request("a2"), {
      secret: SECRET,
      store: () => bad.store,
      tickets: bad.tickets,
      defer: bad.defer,
      afterProcessed: () => {
        throw new Error("x")
      },
    })
    await bad.deferred[0]()
    expect(bad.rows.get("a2")?.processed).toBe(true)

    const failing = setup(async () => Promise.reject(new Error("db down")) as never)
    const never = vi.fn()
    await handleWebhook(request("a3"), { secret: SECRET, store: () => failing.store, tickets: failing.tickets, defer: failing.defer, afterProcessed: never })
    await failing.deferred[0]()
    err.mockRestore()
    expect(never).not.toHaveBeenCalled()
  })
})
