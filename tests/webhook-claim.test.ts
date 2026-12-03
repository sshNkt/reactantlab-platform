import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { claimRows } from "./stubs/claim-rows"
import { CLAIM_TIMEOUT_SECONDS, handleWebhook, type EventStore } from "@/lib/github/events"

const SECRET = "test-secret"
const body = JSON.stringify({ action: "added", member: { id: 42 }, repository: { id: 900, full_name: "org/repo" } })
const request = (id: string) =>
  new Request("http://localhost/api/github/webhook", {
    method: "POST",
    body,
    headers: {
      "x-github-event": "member",
      "x-github-delivery": id,
      "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex"),
    },
  })

function claimStore() {
  const { rows, clock, methods } = claimRows()
  const processEvent = vi.fn()
  const store: EventStore = {
    ...methods,
    hasLiveRunForRepo: async () => true,
    findRunsByRepoId: async () => {
      processEvent()
      await new Promise((r) => setTimeout(r, 10))
      return []
    },
    getGithubId: async () => 42,
    markInviteAccepted: async () => undefined,
  }
  return { store, rows, clock, processEvent }
}

describe("atomic claim of a delivery", () => {
  it("two parallel deliveries with one id run the handler once", async () => {
    const { store, processEvent } = claimStore()
    const deps = { secret: SECRET, store: () => store }
    const [a, b] = await Promise.all([handleWebhook(request("d1"), deps), handleWebhook(request("d1"), deps)])
    expect(processEvent).toHaveBeenCalledTimes(1)
    const bodies = [await a.json(), await b.json()]
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(bodies).toContainEqual({ ok: true, duplicate: true, in_progress: true })
  })

  it("retries an unfinished delivery whose claim is older than the timeout", async () => {
    const { store, rows, clock, processEvent } = claimStore()
    rows.set("d2", { processed: false, claimedAt: clock.now - (CLAIM_TIMEOUT_SECONDS + 1) * 1000, token: "old" })
    const res = await handleWebhook(request("d2"), { secret: SECRET, store: () => store })
    expect(await res.json()).toEqual({ ok: true, handled: true })
    expect(processEvent).toHaveBeenCalledTimes(1)
    expect(rows.get("d2")?.processed).toBe(true)
  })

  it("does not run a delivery with a fresh claim", async () => {
    const { store, rows, clock, processEvent } = claimStore()
    rows.set("d3", { processed: false, claimedAt: clock.now - (CLAIM_TIMEOUT_SECONDS - 1) * 1000, token: "fresh" })
    const res = await handleWebhook(request("d3"), { secret: SECRET, store: () => store })
    expect(await res.json()).toEqual({ ok: true, duplicate: true, in_progress: true })
    expect(processEvent).not.toHaveBeenCalled()
  })

  it("answers duplicate for a processed delivery", async () => {
    const { store, rows, processEvent } = claimStore()
    rows.set("d4", { processed: true, claimedAt: null, token: null })
    const res = await handleWebhook(request("d4"), { secret: SECRET, store: () => store })
    expect(await res.json()).toEqual({ ok: true, duplicate: true })
    expect(processEvent).not.toHaveBeenCalled()
  })

  it("frees the claim when the handler fails, so a redelivery runs at once", async () => {
    const { store, rows, processEvent } = claimStore()
    vi.spyOn(store, "findRunsByRepoId").mockRejectedValueOnce(new Error("boom"))
    const deps = { secret: SECRET, store: () => store }
    expect((await handleWebhook(request("d5"), deps)).status).toBe(500)
    expect(rows.get("d5")?.claimedAt).toBeNull()
    expect((await handleWebhook(request("d5"), deps)).status).toBe(200)
    expect(processEvent).toHaveBeenCalledTimes(1)
  })

  it("a late failure of an expired handler does not release the new claim", async () => {
    const { store, rows, clock } = claimStore()
    const first = await store.claimEvent({ delivery_id: "d6", event: "member", action: null, repo: null, repo_id: null, payload: {} }, CLAIM_TIMEOUT_SECONDS)
    clock.now += (CLAIM_TIMEOUT_SECONDS + 1) * 1000
    const second = await store.claimEvent({ delivery_id: "d6", event: "member", action: null, repo: null, repo_id: null, payload: {} }, CLAIM_TIMEOUT_SECONDS)
    expect(first.status).toBe("claimed")
    expect(second.status).toBe("claimed")
    if (first.status !== "claimed" || second.status !== "claimed") return
    await store.releaseClaim("d6", first.token)
    expect(rows.get("d6")?.token).toBe(second.token)
    expect(rows.get("d6")?.claimedAt).not.toBeNull()
    const third = await store.claimEvent({ delivery_id: "d6", event: "member", action: null, repo: null, repo_id: null, payload: {} }, CLAIM_TIMEOUT_SECONDS)
    expect(third.status).toBe("in_progress")
    await store.markProcessed("d6", first.token)
    expect(rows.get("d6")?.processed).toBe(false)
  })
})
