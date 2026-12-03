import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { handleWebhook, type EventStore, type StoredEvent } from "@/lib/github/events"
import { claimRows } from "./stubs/claim-rows"

const SECRET = "s"
const sign = (b: string) => "sha256=" + createHmac("sha256", SECRET).update(b).digest("hex")
const post = (body: string, event: string, id: string) =>
  new Request("http://localhost/x", { method: "POST", body, headers: { "x-github-event": event, "x-github-delivery": id, "x-hub-signature-256": sign(body) } })

function setup(live: boolean) {
  const { methods } = claimRows()
  const claimed: StoredEvent[] = []
  const tickets = { store: { getSprintRun: vi.fn() } }
  const store: EventStore = {
    ...methods,
    claimEvent: async (e, lease) => {
      claimed.push(e)
      return methods.claimEvent(e, lease)
    },
    hasLiveRunForRepo: vi.fn(async () => live),
    findRunsByRepoId: vi.fn(async () => []),
    getGithubId: async () => 1,
    markInviteAccepted: async () => undefined,
  }
  const processed = vi.spyOn(store, "markProcessed")
  return { store, claimed, tickets, processed, runsLookup: store.findRunsByRepoId as ReturnType<typeof vi.fn> }
}

const repoBody = JSON.stringify({ action: "added", member: { id: 1 }, repository: { id: 900, full_name: "org/secret-name" } })

describe("webhook and the deletion (RL-16)", () => {
  it("a repository with a live run: the payload and the name are stored, repo_id too", async () => {
    const w = setup(true)
    const res = await handleWebhook(post(repoBody, "member", "d1"), { secret: SECRET, store: () => w.store })
    expect(res.status).toBe(200)
    expect(w.claimed[0]).toMatchObject({ repo: "org/secret-name", repo_id: 900 })
    expect(w.claimed[0].payload).not.toEqual({})
    expect(w.runsLookup).toHaveBeenCalled()
  })

  it("no live run (never had one, or the user has the mark): payload {}, repo null, repo_id kept, nothing processed", async () => {
    const w = setup(false)
    const tickets = vi.fn()
    const res = await handleWebhook(post(repoBody, "member", "d2"), { secret: SECRET, store: () => w.store, tickets })
    expect(res.status).toBe(200)
    expect(w.claimed[0]).toMatchObject({ repo: null, repo_id: 900, payload: {} })
    expect(w.runsLookup).not.toHaveBeenCalled()
    expect(tickets).not.toHaveBeenCalled()
    expect(w.processed).toHaveBeenCalled() // still marked processed: dedupe holds
  })

  it("no repository id in the payload: payload {} and repo_id null", async () => {
    const w = setup(true)
    const body = JSON.stringify({ action: "x", zen: "hi" })
    await handleWebhook(post(body, "ping", "d3"), { secret: SECRET, store: () => w.store })
    expect(w.claimed[0]).toMatchObject({ repo: null, repo_id: null, payload: {} })
    expect(w.store.hasLiveRunForRepo).not.toHaveBeenCalled()
  })

  it("an event the app does not handle is never stored, even for a live repository", async () => {
    const w = setup(true)
    const body = JSON.stringify({ action: "created", repository: { id: 900, full_name: "org/r" } })
    await handleWebhook(post(body, "issues", "d4"), { secret: SECRET, store: () => w.store })
    expect(w.claimed[0]).toMatchObject({ repo: null, payload: {} })
  })
})
