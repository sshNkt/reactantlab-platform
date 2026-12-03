import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore } from "@/lib/github/events"
import { claimRows } from "./stubs/claim-rows"
import { REPO, REPO_ID, openPull, passReport, pullPayload, world } from "./stubs/ticket-world"

const SECRET = "test-secret"
function post(event: string, id: string, payload: unknown) {
  const body = JSON.stringify(payload)
  return new Request("http://localhost/api/github/webhook", {
    method: "POST",
    body,
    headers: {
      "x-github-event": event,
      "x-github-delivery": id,
      "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex"),
    },
  })
}

function setup() {
  const w = world()
  const { rows, methods } = claimRows()
  const eventStore: EventStore = {
    ...methods,
    hasLiveRunForRepo: async (id) => id === REPO_ID,
    findRunsByRepoId: async (id) => (id === REPO_ID ? [{ id: "sr1", user_id: "u1" }] : []),
    getGithubId: async () => 42,
    markInviteAccepted: async () => undefined,
  }
  const deps = { secret: SECRET, store: () => eventStore, tickets: () => w.deps }
  return { w, rows, eventStore, deps }
}

const merged = { ...pullPayload(1, "slot-101-work", "s1", "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }), action: "closed" }

describe("webhook and the ticket loop", () => {
  it("two simultaneous deliveries of pull_request closed (merged) move the day once", async () => {
    const { w, deps } = setup()
    await w.start()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-work", headSha: "s1" }))
    await handleWebhook(post("pull_request", "d0", { ...pullPayload(1, "slot-101-work", "s1"), action: "opened" }), deps)
    passReport(w, "SLOT-101", "s1")
    w.pulls.set(1, openPull(1, { headRef: "slot-101-work", headSha: "s1", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    const [a, b] = await Promise.all([
      handleWebhook(post("pull_request", "d1", merged), deps),
      handleWebhook(post("pull_request", "d1", merged), deps),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
    expect(w.byCode("SLOT-101").status).toBe("done")
    expect(w.byCode("SLOT-102").status).toBe("open")
    expect(w.activity.filter((x) => x.kind === "merged")).toHaveLength(1)
  })

  it("a redelivery with another delivery id (manual redeliver) is also harmless", async () => {
    const { w, deps } = setup()
    await w.start()
    w.pulls.set(1, openPull(1, { headRef: "slot-101-work", headSha: "s1" }))
    await handleWebhook(post("pull_request", "d1", { ...pullPayload(1, "slot-101-work", "s1"), action: "opened" }), deps)
    passReport(w, "SLOT-101", "s1")
    w.pulls.set(1, openPull(1, { headRef: "slot-101-work", headSha: "s1", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    await handleWebhook(post("pull_request", "d2", merged), deps)
    await handleWebhook(post("pull_request", "d3", merged), deps)
    expect(w.sprintRuns.get("sr1")!.current_day).toBe(2)
  })

  it("member added writes 'You joined' once", async () => {
    const { w, deps } = setup()
    await w.start()
    const member = { action: "added", member: { id: 42 }, repository: { id: REPO_ID, full_name: REPO } }
    await handleWebhook(post("member", "m1", member), deps)
    await handleWebhook(post("member", "m2", member), deps)
    const joined = w.activity.filter((a) => a.kind === "joined")
    expect(joined).toHaveLength(1)
    expect(joined[0]).toMatchObject({ params: { repo: REPO }, url: `https://github.com/${REPO}` })
  })

  it("a failing handler frees the claim, a redelivery then works", async () => {
    const { w, deps, rows } = setup()
    await w.start()
    vi.spyOn(w.store, "findActiveSprintRun").mockRejectedValueOnce(new Error("db down"))
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    expect((await handleWebhook(post("push", "p1", { ref: "refs/heads/slot-101-x", repository: { id: REPO_ID, full_name: REPO }, commits: [] }), deps)).status).toBe(500)
    expect(rows.get("p1")?.claimedAt).toBeNull()
    expect((await handleWebhook(post("push", "p1", { ref: "refs/heads/slot-101-x", repository: { id: REPO_ID, full_name: REPO }, commits: [] }), deps)).status).toBe(200)
    expect(w.byCode("SLOT-101").branch).toBe("slot-101-x")
    spy.mockRestore()
  })

  it("logs when the claim was taken over before the processed mark", async () => {
    const { w, deps, eventStore } = setup()
    await w.start()
    vi.spyOn(eventStore, "markProcessed").mockResolvedValueOnce(false)
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    await handleWebhook(post("push", "p2", { ref: "refs/heads/feature", repository: { id: REPO_ID, full_name: REPO } }), deps)
    expect(info.mock.calls.some((c) => String(c[0]).includes("event=push") && String(c[0]).includes("delivery=p2"))).toBe(true)
    info.mockRestore()
  })

  it("push is a handled event", async () => {
    const { w, deps } = setup()
    await w.start()
    const res = await handleWebhook(post("push", "p3", { ref: "refs/heads/slot-101-x", repository: { id: REPO_ID, full_name: REPO }, commits: [{ id: "c" }] }), deps)
    expect(await res.json()).toEqual({ ok: true, handled: true })
  })
})
