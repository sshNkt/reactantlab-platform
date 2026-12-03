import { beforeEach, describe, expect, it, vi } from "vitest"

const getUser = vi.fn()
const deleteNote = vi.fn()
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { deletion_started_at: null }, error: null }) }) }) }) }) }))
vi.mock("@/lib/memory/store", () => ({ deleteNote: (...a: unknown[]) => deleteNote(...a) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

const ID = "22222222-2222-4222-8222-222222222222"

beforeEach(() => {
  getUser.mockReset()
  deleteNote.mockReset()
  getUser.mockResolvedValue({ data: { user: { id: "session-user" } } })
  deleteNote.mockResolvedValue(true)
})

describe("deleteMemoryNoteAction", () => {
  it("refuses anything that is not a uuid, before the session or the database are touched", async () => {
    const { deleteMemoryNoteAction } = await import("@/app/app/team/actions")
    for (const bad of [undefined, null, 5, "", "x", `${ID}; drop table memories`, { id: ID }]) expect(await deleteMemoryNoteAction(bad)).toEqual({ ok: false })
    expect(getUser).not.toHaveBeenCalled()
    expect(deleteNote).not.toHaveBeenCalled()
  })
  it("takes the user from the session only", async () => {
    const { deleteMemoryNoteAction } = await import("@/app/app/team/actions")
    expect(await deleteMemoryNoteAction(ID)).toEqual({ ok: true })
    expect(deleteNote).toHaveBeenCalledWith("session-user", ID)
  })
  it("answers the same whether the note is missing, deleted or someone else's", async () => {
    const { deleteMemoryNoteAction } = await import("@/app/app/team/actions")
    deleteNote.mockResolvedValueOnce(false)
    expect(await deleteMemoryNoteAction(ID)).toEqual({ ok: true })
  })
  it("no session or a failure is an error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const { deleteMemoryNoteAction } = await import("@/app/app/team/actions")
    getUser.mockResolvedValueOnce({ data: { user: null } })
    expect(await deleteMemoryNoteAction(ID)).toEqual({ ok: false })
    deleteNote.mockRejectedValueOnce(new Error("db"))
    expect(await deleteMemoryNoteAction(ID)).toEqual({ ok: false })
  })
})

describe("deleteNote (the store)", () => {
  it("updates only an active row of this user by id", async () => {
    vi.doUnmock("@/lib/memory/store")
    vi.resetModules()
    const { deleteNote: real } = await import("@/lib/memory/store")
    const calls: string[] = []
    const chain: Record<string, unknown> = {}
    const result = { data: [{ id: ID }], error: null }
    for (const m of ["eq", "is"]) chain[m] = (...a: unknown[]) => (calls.push(`${m}:${a.join(",")}`), chain)
    chain.select = async () => result
    const db = { from: () => ({ update: (v: { deleted_at: string }) => (calls.push(`update:${typeof v.deleted_at}`), chain) }) }
    expect(await real("u9", ID, db as never)).toBe(true)
    expect(calls).toEqual(["update:string", `eq:id,${ID}`, "eq:user_id,u9", "is:deleted_at,"])
    result.data = []
    expect(await real("u9", ID, db as never)).toBe(false)
  })
})
