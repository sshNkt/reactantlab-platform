import type { MemoryStore } from "./ensure"
import { chatRedNote } from "./rules"

/**
 * Kai: a question was saved in the chat. If the ticket has a red criterion of its own set, the first one by order is remembered
 * (`chat_red`, source `chat:<message id>`); everything green or not run: no note. Never throws: the chat must not fail because of the memory.
 * Returns true when a note was written (inserted or updated).
 */
export async function rememberChatQuestion(
  store: Pick<MemoryStore, "upsert">,
  input: { userId: string; sprintRunId: string; ticketRunId: string; code: string; criteria: ReadonlyArray<{ text: string; state: string }>; messageId: string },
  log: (error: unknown) => void = () => {},
): Promise<boolean> {
  try {
    const note = chatRedNote({ code: input.code, criteria: input.criteria, ticketRunId: input.ticketRunId, messageId: input.messageId })
    if (!note) return false
    return (await store.upsert({ userId: input.userId, sprintRunId: input.sprintRunId, note })) !== "deleted"
  } catch (error) {
    log(error)
    return false
  }
}
