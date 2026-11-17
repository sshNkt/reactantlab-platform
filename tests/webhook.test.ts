import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import { MAX_BODY_BYTES } from "@/lib/github/webhook"

const SECRET = "test-secret"
const sign = (body: string) => "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex")

function memoryStore() {
  const events = new Map<string, { processed: boolean }>()
  // two runs of one user on the same repository (sprint 2 reuses the repo)
  const runs = [
    { id: "run-1", user_id: "u1", invite_status: "pending", repo_id: 900 },
    { id: "run-2", user_id: "u1", invite_status: "pending", repo_id: 900 },
  ]
  const store: EventStore = {
    insertEvent: async (e) => {
      const prev = events.get(e.delivery_id)
      if (prev) return { duplicate: true, processed: prev.processed }
      events.set(e.delivery_id, { processed: false })
      return { duplicate: false }
    },
    markProcessed: async (id) => {
      events.get(id)!.processed = true
    },
    findRunsByRepoId: async (id) => runs.filter((r) => r.repo_id === id),
    getGithubId: async () => 42,
    markInviteAccepted: vi.fn(async (userId: string, repoId: number) => {
      runs.filter((r) => r.user_id === userId && r.repo_id === repoId).forEach((r) => (r.invite_status = "accepted"))
    }),
  }
  return { store, events, runs }
}

function post(body: string | ReadableStream, headers: Record<string, string>) {
  return new Request("http://localhost/api/github/webhook", {
    method: "POST",
    headers,
    body,
    // @ts-expect-error Node fetch needs duplex for stream bodies
    duplex: "half",
  })
}

const memberAdded = JSON.stringify({ action: "added", member: { id: 42, login: "octo" }, repository: { id: 900, full_name: "org/renamed-repo" } })
const headers = (body: string, id = "d1", event = "member") => ({
  "x-github-event": event,
  "x-github-delivery": id,
  "x-hub-signature-256": sign(body),
})

describe("webhook receiver", () => {
  it("accepts a valid signature and stores the event", async () => {
    const { store, events } = memoryStore()
    const res = await handleWebhook(post(memberAdded, headers(memberAdded)), { secret: SECRET, store: () => store })
    expect(res.status).toBe(200)
    expect(events.get("d1")).toEqual({ processed: true })
  })

  it("rejects an invalid signature", async () => {
    const { store, events } = memoryStore()
    const h = { ...headers(memberAdded), "x-hub-signature-256": "sha256=" + "0".repeat(64) }
    const res = await handleWebhook(post(memberAdded, h), { secret: SECRET, store: () => store })
    expect(res.status).toBe(401)
    expect(events.size).toBe(0)
  })

  it("rejects a missing signature", async () => {
    const { store } = memoryStore()
    const h: Record<string, string> = headers(memberAdded)
    delete h["x-hub-signature-256"]
    const res = await handleWebhook(post(memberAdded, h), { secret: SECRET, store: () => store })
    expect(res.status).toBe(401)
  })

  it("does not process a duplicate delivery id twice", async () => {
    const { store } = memoryStore()
    const deps = { secret: SECRET, store: () => store }
    await handleWebhook(post(memberAdded, headers(memberAdded)), deps)
    const res = await handleWebhook(post(memberAdded, headers(memberAdded)), deps)
    expect(await res.json()).toEqual({ ok: true, duplicate: true })
    expect(store.markInviteAccepted).toHaveBeenCalledTimes(1)
  })

  it("rejects a body over the limit while streaming, even without Content-Length", async () => {
    const { store, events } = memoryStore()
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const stream = new ReadableStream({
      pull(controller) {
        sent += chunk.byteLength
        controller.enqueue(chunk)
        if (sent > MAX_BODY_BYTES * 3) controller.close()
      },
    })
    const res = await handleWebhook(post(stream, headers("x")), { secret: SECRET, store: () => store })
    expect(res.status).toBe(413)
    expect(sent).toBeLessThan(MAX_BODY_BYTES * 2)
    expect(events.size).toBe(0)
  })

  it("rejects an oversized Content-Length up front", async () => {
    const { store } = memoryStore()
    const h = { ...headers(memberAdded), "content-length": String(MAX_BODY_BYTES + 1) }
    const res = await handleWebhook(post(memberAdded, h), { secret: SECRET, store: () => store })
    expect(res.status).toBe(413)
  })

  it("member added matches by repository id (not by name) and accepts every run of that repository", async () => {
    const { store, runs } = memoryStore()
    await handleWebhook(post(memberAdded, headers(memberAdded)), { secret: SECRET, store: () => store })
    expect(runs.map((r) => r.invite_status)).toEqual(["accepted", "accepted"])
  })

  it("member added for an unknown repository id changes nothing", async () => {
    const { store, runs } = memoryStore()
    const body = JSON.stringify({ action: "added", member: { id: 42 }, repository: { id: 1, full_name: "org/slotly-octo" } })
    await handleWebhook(post(body, headers(body)), { secret: SECRET, store: () => store })
    expect(runs.every((r) => r.invite_status === "pending")).toBe(true)
  })

  it("member added for another user leaves the run pending", async () => {
    const { store, runs } = memoryStore()
    const body = JSON.stringify({ action: "added", member: { id: 7 }, repository: { id: 900, full_name: "org/slotly-octo" } })
    await handleWebhook(post(body, headers(body)), { secret: SECRET, store: () => store })
    expect(runs[0].invite_status).toBe("pending")
  })

  it("strips U+0000 from the stored payload but verifies the signature on the original bytes", async () => {
    const { store } = memoryStore()
    const insert = vi.spyOn(store, "insertEvent")
    const body = JSON.stringify({ action: "opened", pull_request: { body: "a\u0000b" }, repository: { id: 900 }, "k\u0000": 1 })
    expect(body).toContain("\\u0000")
    const res = await handleWebhook(post(body, headers(body, "d3", "pull_request")), { secret: SECRET, store: () => store })
    expect(res.status).toBe(200)
    const stored = JSON.stringify(insert.mock.calls[0][0].payload)
    expect(stored).not.toContain("\\u0000")
    expect(stored).toContain('"body":"ab"')
  })

  it("only records pull_request events", async () => {
    const { store, events, runs } = memoryStore()
    const body = JSON.stringify({ action: "closed", pull_request: { merged: true }, repository: { id: 900, full_name: "org/slotly-octo" } })
    const res = await handleWebhook(post(body, headers(body, "d2", "pull_request")), { secret: SECRET, store: () => store })
    expect(res.status).toBe(200)
    expect(events.get("d2")?.processed).toBe(true)
    expect(runs[0].invite_status).toBe("pending")
  })
})
