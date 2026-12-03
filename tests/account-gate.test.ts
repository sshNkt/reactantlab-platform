import { beforeEach, describe, expect, it, vi } from "vitest"

// The signed-in user and the deletion mark of the session client.
const state = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, row: { deletion_started_at: null } as { deletion_started_at: string | null } | null, redirected: "" }))

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }) }) }),
  }),
}))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    state.redirected = to
    throw new Error("NEXT_REDIRECT")
  },
}))
vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }))
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }))

const sideEffects = vi.hoisted(() => ({
  startProject: vi.fn(),
  resendInvite: vi.fn(),
  recordRead: vi.fn(),
  reconcileForScreen: vi.fn(),
  sendChatMessage: vi.fn(),
  saveRetroFeedback: vi.fn(),
  startNextSprint: vi.fn(),
  markStandupsRead: vi.fn(),
  deleteNote: vi.fn(),
}))
vi.mock("@/lib/projects/start-project", () => ({ startProject: sideEffects.startProject }))
vi.mock("@/lib/projects/resend-invite", () => ({ resendInvite: sideEffects.resendInvite }))
vi.mock("@/lib/projects/store", () => ({ createSupabaseStartStore: () => ({}) }))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: async () => ({}), getOrg: () => "org" }))
vi.mock("@/lib/standup/store", () => ({ createSupabaseStandupWriter: () => ({}), markStandupsRead: sideEffects.markStandupsRead }))
vi.mock("@/lib/tickets/start", () => ({ ensureTicketRuns: vi.fn() }))
vi.mock("@/lib/tickets/supabase-store", () => ({ createSupabaseTicketStore: () => ({}) }))
vi.mock("@/lib/tickets/read", () => ({ isTicketCode: () => true, recordRead: sideEffects.recordRead }))
vi.mock("@/lib/dashboard/load-sprint", () => ({ reconcileForScreen: sideEffects.reconcileForScreen }))
vi.mock("@/lib/chat/send", () => ({ sendChatMessage: sideEffects.sendChatMessage, defaultSendDeps: () => ({}) }))
vi.mock("@/lib/chat/store", () => ({ createSupabaseChatStore: () => ({}) }))
vi.mock("@/lib/chat/enabled", () => ({ chatEnabled: () => true }))
vi.mock("@/lib/retro/feedback", () => ({ saveRetroFeedback: sideEffects.saveRetroFeedback }))
vi.mock("@/lib/retro/start-sprint", () => ({ startNextSprint: sideEffects.startNextSprint }))
vi.mock("@/lib/retro/store", () => ({ createSupabaseRetroStore: () => ({}) }))
vi.mock("@/lib/retro/work-on-next", () => ({ ensureWorkOnNext: vi.fn() }))
vi.mock("@/lib/memory/store", () => ({ createSupabaseMemoryStore: () => ({}), deleteNote: sideEffects.deleteNote }))

import { getLiveSessionUserId } from "@/lib/account/gate"

const MARKED = { deletion_started_at: "2026-12-03T10:00:00Z" }
const NOTE = "11111111-1111-4111-8111-111111111111"

beforeEach(() => {
  vi.clearAllMocks()
  state.user = { id: "u1" }
  state.row = { deletion_started_at: null }
  state.redirected = ""
})

describe("getLiveSessionUserId", () => {
  it("returns the user without the mark, null for no session, no row or a mark", async () => {
    expect(await getLiveSessionUserId()).toBe("u1")
    state.row = MARKED
    expect(await getLiveSessionUserId()).toBeNull()
    state.row = null
    expect(await getLiveSessionUserId()).toBeNull()
    state.row = { deletion_started_at: null }
    state.user = null
    expect(await getLiveSessionUserId()).toBeNull()
  })
})

describe("every server action refuses a user with the deletion mark", () => {
  it("app actions", async () => {
    const a = await import("@/app/app/actions")
    state.row = MARKED
    expect(await a.startProjectAction()).toEqual({ status: "error" })
    expect(await a.resendInviteAction()).toEqual({ status: "error" })
    await a.markTicketReadAction("T-1")
    expect(await a.reconcileTicketNow()).toEqual({ ok: false })
    expect(sideEffects.startProject).not.toHaveBeenCalled()
    expect(sideEffects.resendInvite).not.toHaveBeenCalled()
    expect(sideEffects.recordRead).not.toHaveBeenCalled()
    expect(sideEffects.reconcileForScreen).not.toHaveBeenCalled()
  })
  it("Kai chat", async () => {
    const { sendKaiMessageAction } = await import("@/app/app/ticket/actions")
    state.row = MARKED
    expect(await sendKaiMessageAction("r", "hi")).toEqual({ status: "error" })
    expect(sideEffects.sendChatMessage).not.toHaveBeenCalled()
  })
  it("retro: feedback and start next sprint", async () => {
    const r = await import("@/app/app/retro/actions")
    state.row = MARKED
    expect(await r.retroFeedbackAction({ status: "idle" }, new FormData())).toEqual({ status: "error" })
    expect(await r.startNextSprintAction()).toEqual({ status: "error" })
    expect(sideEffects.saveRetroFeedback).not.toHaveBeenCalled()
    expect(sideEffects.startNextSprint).not.toHaveBeenCalled()
  })
  it("standup and team", async () => {
    const s = await import("@/app/app/standup/actions")
    const t = await import("@/app/app/team/actions")
    state.row = MARKED
    await s.markStandupReadAction()
    expect(await t.deleteMemoryNoteAction(NOTE)).toEqual({ ok: false })
    expect(sideEffects.markStandupsRead).not.toHaveBeenCalled()
    expect(sideEffects.deleteNote).not.toHaveBeenCalled()
  })
  it("a live user still gets through (the guard is not a blanket refusal)", async () => {
    const t = await import("@/app/app/team/actions")
    sideEffects.deleteNote.mockResolvedValue(true)
    expect(await t.deleteMemoryNoteAction(NOTE)).toEqual({ ok: true })
  })
})

describe("GET /api/ticket-status", () => {
  it("answers 401 to a user with the mark and does not touch the store", async () => {
    vi.resetModules()
    vi.doMock("@/lib/dashboard/ticket-status-store", () => ({ createTicketStatusStore: () => ({}) }))
    const { GET } = await import("@/app/api/ticket-status/route")
    state.row = MARKED
    const res = await GET(new Request("http://localhost/api/ticket-status?ticket=T-1"))
    expect(res.status).toBe(401)
  })
})

describe("getDashboardSession", () => {
  it("sends a marked user to /deleting", async () => {
    vi.resetModules()
    vi.doMock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T>(fn: T) => fn }))
    const { getDashboardSession } = await import("@/lib/dashboard/session")
    state.row = { ...MARKED, github_id: 1, github_login: "x", email: null, avatar_url: null, access_status: "active" } as never
    await expect(getDashboardSession()).rejects.toThrow("NEXT_REDIRECT")
    expect(state.redirected).toBe("/deleting")
  })
})
