import { describe, expect, it } from "vitest"
import type { MemoryNote } from "@/lib/dashboard/types"
import { noRemovals, removeNote, restoreNote, visibleNotes } from "@/lib/memory/removal"

// The project has no jsdom or testing-library (and no new dependency is added), so the logic of the list is a pure module that the component renders from.
const note = (id: string): MemoryNote => ({ id, persona: "ana", kind: "work-on", text: `note ${id}`, ticket: "SLOT-101", date: "2026-12-01T10:00:00Z" })

describe("the list is built from the props on every render", () => {
  it("a page that was rendered empty shows a note as soon as the props carry it", () => {
    expect(visibleNotes([], noRemovals)).toEqual([])
    expect(visibleNotes([note("a")], noRemovals).map((n) => n.id)).toEqual(["a"])
  })
  it("a note deleted in this tab stays away on a re-render with the same list, until the server sends a list without it", () => {
    const props = [note("a"), note("b")]
    const state = removeNote(noRemovals, "a")
    expect(visibleNotes(props, state).map((n) => n.id)).toEqual(["b"])
    expect(visibleNotes(props, state).map((n) => n.id)).toEqual(["b"]) // same props again
    expect(visibleNotes([note("b")], state).map((n) => n.id)).toEqual(["b"]) // the server caught up
    expect(visibleNotes([note("b"), note("c")], state).map((n) => n.id)).toEqual(["b", "c"]) // a new note still appears
  })
  it("removing does not mutate the earlier state", () => {
    const state = removeNote(noRemovals, "a")
    expect(noRemovals.removed.size).toBe(0)
    expect(state.removed.has("a")).toBe(true)
  })
})

describe("rollback when the server refuses", () => {
  it("the note comes back in its place and its error is set; a new delete clears the error", () => {
    const props = [note("a"), note("b"), note("c")]
    let state = removeNote(noRemovals, "b")
    expect(visibleNotes(props, state).map((n) => n.id)).toEqual(["a", "c"])
    state = restoreNote(state, "b")
    expect(visibleNotes(props, state).map((n) => n.id)).toEqual(["a", "b", "c"])
    expect(state.failed).toBe("b")
    state = removeNote(state, "a")
    expect(state.failed).toBeNull()
  })
  it("rolling back one note keeps the other deletions", () => {
    const state = restoreNote(removeNote(removeNote(noRemovals, "a"), "b"), "b")
    expect(visibleNotes([note("a"), note("b")], state).map((n) => n.id)).toEqual(["b"])
  })
})
