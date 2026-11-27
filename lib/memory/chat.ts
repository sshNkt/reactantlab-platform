import { errorLine } from "@/lib/tickets/errors"
import type { MemoryStore } from "./ensure"
import { chatRedNote } from "./rules"

export type MemoryLog = { info?(line: string): void; error(line: string): void }

/**
 * Kai: a question was saved in the chat. If the ticket has a red criterion of its own set, the first one by order is remembered
 * (`chat_red`, source `chat:<message id>`). A quiet exit writes one log line `[memory] memory skipped: <reason>` with the ticket code and
 * the message id only (never the student's text or a criterion): `no current report` (every criterion is not run yet), `no red criterion`
 * (a report, nothing failed), `topic deleted` (the user deleted this topic). Never throws: the chat must not fail because of the memory.
 * Returns true when a note was written (inserted or updated).
 */
export async function rememberChatQuestion(
  store: Pick<MemoryStore, "upsert">,
  input: { userId: string; sprintRunId: string; ticketRunId: string; code: string; criteria: ReadonlyArray<{ text: string; state: string }>; messageId: string },
  log: MemoryLog = { error: () => {} },
): Promise<boolean> {
  const skip = (reason: string) => log.info?.(`[memory] memory skipped: ${reason} ticket=${input.code} message=${input.messageId}`)
  try {
    const note = chatRedNote({ code: input.code, criteria: input.criteria, ticketRunId: input.ticketRunId, messageId: input.messageId })
    if (!note) {
      skip(input.criteria.every((c) => c.state === "not-run") ? "no current report" : "no red criterion")
      return false
    }
    if ((await store.upsert({ userId: input.userId, sprintRunId: input.sprintRunId, note })) === "deleted") {
      skip("topic deleted")
      return false
    }
    return true
  } catch (error) {
    log.error(errorLine("chat memory failed", error, "memory"))
    return false
  }
}
