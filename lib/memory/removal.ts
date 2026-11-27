import type { MemoryNote } from "@/lib/dashboard/types"

/**
 * Local state of the notes list on the Team screen (client). The list itself always comes from the props (the server): this holds only what
 * the user did in this tab: the ids deleted but not yet gone from the props, and the note whose deletion failed. A page that stays open
 * (Next keeps the state of visited pages) therefore shows new notes as soon as the server sends them.
 */
export type RemovalState = { removed: ReadonlySet<string>; failed: string | null }

export const noRemovals: RemovalState = { removed: new Set(), failed: null }

/** The notes to show: the props without what was deleted in this tab. */
export const visibleNotes = (notes: ReadonlyArray<MemoryNote>, state: RemovalState): MemoryNote[] => notes.filter((n) => !state.removed.has(n.id))

/** Optimistic delete: the note disappears at once and an earlier error is cleared. */
export const removeNote = (state: RemovalState, id: string): RemovalState => ({ removed: new Set([...state.removed, id]), failed: null })

/** The server refused: the note comes back where it was (the order is the one of the props) and its error is shown. */
export const restoreNote = (state: RemovalState, id: string): RemovalState => ({ removed: new Set([...state.removed].filter((x) => x !== id)), failed: id })
