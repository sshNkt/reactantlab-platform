import { describe, expect, it, vi } from "vitest"
import { reconcileInvite } from "@/lib/projects/reconcile"
import { recordJoined } from "@/lib/tickets/handle-event"
import { world } from "./stubs/ticket-world"

const NOW = Date.parse("2026-11-17T12:00:00Z")
const invitee = { id: 42, login: "octo" }
const run = { id: "sr1", repo: "org/slotly-octo", repo_id: 900, invite_status: "pending" as const, invited_at: new Date(NOW - 3_600_000).toISOString(), invite_checked_at: null }
const collaborator = { paginate: async () => [], request: async () => ({ status: 204 }) }

describe("You joined, written when the reconcile finds the accepted invite", () => {
  it("writes the line once, with the dedupe key of the member webhook", async () => {
    const w = world()
    const onAccepted = () => recordJoined({ store: w.store }, { id: "sr1", user_id: "u1" }, run.repo)
    const deps = { getGh: async () => collaborator as never, setStatus: vi.fn(async () => undefined), markChecked: vi.fn(), now: () => NOW, onAccepted }
    expect(await reconcileInvite(run, invitee, deps)).toBe("accepted")
    expect(w.activity.map((a) => a.kind)).toEqual(["joined"])
    expect(w.activity[0]).toMatchObject({ params: { repo: "org/slotly-octo" }, dedupe_key: "joined:org/slotly-octo" })
    // the webhook arriving later (or a second check) adds nothing
    await recordJoined({ store: w.store }, { id: "sr1", user_id: "u1" }, "org/slotly-octo")
    await onAccepted()
    expect(w.activity).toHaveLength(1)
  })

  it("is not called for a pending or expired invite", async () => {
    const onAccepted = vi.fn(async () => undefined)
    const base = { setStatus: vi.fn(async () => undefined), markChecked: vi.fn(async () => undefined), now: () => NOW, onAccepted }
    const listed = { paginate: async () => [{ id: 9, expired: false, invitee: { id: 42, login: "octo" } }], request: vi.fn() }
    await reconcileInvite(run, invitee, { ...base, getGh: async () => listed as never })
    const expired = { paginate: async () => [{ id: 9, expired: true, invitee: { id: 42, login: "octo" } }], request: vi.fn() }
    await reconcileInvite(run, invitee, { ...base, getGh: async () => expired as never })
    expect(onAccepted).not.toHaveBeenCalled()
  })

  it("keeps the invite pending when the line cannot be written, so the next check retries", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const setStatus = vi.fn(async () => undefined)
    const deps = { getGh: async () => collaborator as never, setStatus, markChecked: vi.fn(), now: () => NOW, onAccepted: async () => { throw new Error("db down") } }
    expect(await reconcileInvite(run, invitee, deps)).toBe("pending")
    expect(setStatus).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
