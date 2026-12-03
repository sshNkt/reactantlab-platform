import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { claimRows } from "./stubs/claim-rows"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import type { TicketDeps } from "@/lib/tickets/deps"

const SECRET = "test-secret"
const bodyOf = (event: string) =>
  JSON.stringify({ action: "completed", repository: { id: 900, full_name: "org/repo" }, workflow_run: { id: 1, path: "other.yml" }, event })
const request = (id: string, event: string) => {
  const body = bodyOf(event)
  return new Request("http://localhost/api/github/webhook", {
    method: "POST",
    body,
    headers: { "x-github-event": event, "x-github-delivery": id, "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") },
  })
}

/** Ticket deps whose store fails or waits as told; the handler reads `findActiveSprintRun` first. */
function setup(findRun: () => Promise<null>) {
  const { rows, methods } = claimRows()
  const store: EventStore = { ...methods, hasLiveRunForRepo: async () => true, findRunsByRepoId: async () => [], getGithubId: async () => 1, markInviteAccepted: async () => undefined }
  const tickets = (): TicketDeps => ({ store: { findActiveSprintRun: findRun } as never, gh: {} as never })
  const deferred: Array<() => Promise<void>> = []
  const defer = (task: () => Promise<void>) => void deferred.push(task)
  return { rows, store, tickets, deferred, defer }
}

describe("workflow_run: answer first, handle after", () => {
  it("claims, answers 200 at once, and handles and marks processed only when the deferred task runs", async () => {
    const find = vi.fn(async () => null)
    const s = setup(find)
    const res = await handleWebhook(request("w1", "workflow_run"), { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, deferred: true })
    // claimed, not handled, not processed
    expect(s.rows.get("w1")).toMatchObject({ processed: false })
    expect(s.rows.get("w1")?.token).not.toBeNull()
    expect(find).not.toHaveBeenCalled()
    expect(s.deferred).toHaveLength(1)

    await s.deferred[0]()
    expect(find).toHaveBeenCalledTimes(1)
    expect(s.rows.get("w1")?.processed).toBe(true)
  })

  it("a duplicate delivery is not deferred", async () => {
    const s = setup(async () => null)
    const deps = { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer }
    await handleWebhook(request("w2", "workflow_run"), deps)
    const second = await handleWebhook(request("w2", "workflow_run"), deps)
    expect(await second.json()).toMatchObject({ duplicate: true })
    expect(s.deferred).toHaveLength(1)
  })

  it("an error in the deferred task frees the claim (with the token) and is logged without payload", async () => {
    const s = setup(async () => {
      throw new Error("db down")
    })
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const res = await handleWebhook(request("w3", "workflow_run"), { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer })
    expect(res.status).toBe(200)
    await expect(s.deferred[0]()).resolves.toBeUndefined()
    expect(s.rows.get("w3")).toMatchObject({ processed: false, claimedAt: null, token: null })
    const logged = JSON.stringify(spy.mock.calls)
    expect(logged).toContain("deferred failed")
    expect(logged).not.toContain("workflow_run\":")
    spy.mockRestore()
    // GitHub's redelivery can claim it again
    const again = await handleWebhook(request("w3", "workflow_run"), { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer })
    expect(await again.json()).toMatchObject({ deferred: true })
  })

  it("other events are handled before answering, even when defer is available", async () => {
    const find = vi.fn(async () => null)
    const s = setup(find)
    const res = await handleWebhook(request("w4", "push"), { secret: SECRET, store: () => s.store, tickets: s.tickets, defer: s.defer })
    expect(await res.json()).toEqual({ ok: true, handled: true })
    expect(s.deferred).toHaveLength(0)
    expect(s.rows.get("w4")?.processed).toBe(true)
  })

  it("without defer, workflow_run is handled synchronously and an error is a 500", async () => {
    const s = setup(async () => {
      throw new Error("db down")
    })
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const res = await handleWebhook(request("w5", "workflow_run"), { secret: SECRET, store: () => s.store, tickets: s.tickets })
    expect(res.status).toBe(500)
    spy.mockRestore()
  })
})
