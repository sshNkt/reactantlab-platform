import "server-only"
import { logError } from "@/lib/tickets/errors"
import { memoryBlock } from "./prompt"
import { loadActiveNotes } from "./store"
import type { StoredNote } from "./types"

/**
 * The memory block of a persona for the user's prompt. Any failure to read gives an empty memory (the review and the chat go on without it).
 * `read` is replaceable in tests.
 */
export async function loadMemoryBlock(persona: "ana" | "kai", userId: string, read: (userId: string) => Promise<StoredNote[]> = (id) => loadActiveNotes(id)): Promise<string> {
  try {
    return memoryBlock(await read(userId), persona)
  } catch (error) {
    logError("memory read failed", error, "memory")
    return ""
  }
}
