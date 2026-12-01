import { errorLine } from "@/lib/tickets/errors"
import { capPerPersona, type MemoryStore } from "./ensure"
import { chatRedNote } from "./rules"

export type MemoryLog = { info?(line: string): void; error(line: string): void }

/**
 * Kai: a question was saved in the chat. If the ticket has a red criterion of its own set, the first one by order is remembered
 * (`chat_red`, source `chat:<message id>`). A quiet exit writes one log line `[memory] memory skipped: <reason>` with the ticket code and
 * the message id only (never the student's text or a criterion): `no current report` (every criterion is not run yet), `report not counted` (the current report is blocked: its criteria are not counted), `no red criterion`
 * (a report, nothing failed), `topic deleted` (the user deleted this topic), `persona limit` (Kai already has the most active topics and `chat_red` is not one of them: the same limit as capPerPersona). Never throws: the chat must not fail because of the memory.
 * Returns true when a note was written (inserted or updated).
 */
export async function rememberChatQuestion(
  store: Pick<MemoryStore, "upsert" | "listAll">,
  input: { userId: string; sprintRunId: string; ticketRunId: string; code: string; criteria: ReadonlyArray<{ text: string; state: string }>; messageId: string },
  log: MemoryLog = { error: () => {} },
): Promise<boolean> {
  const skip = (reason: string) => log.info?.(`[memory] memory skipped: ${reason} ticket=${input.code} message=${input.messageId}`)
  try {
    const note = chatRedNote({ code: input.code, criteria: input.criteria, ticketRunId: input.ticketRunId, messageId: input.messageId })
    if (!note) {
      const noReport = input.criteria.every((c) => c.state === "not-run" || c.state === "not-counted")
      if (!noReport) skip("no red criterion")
      else if (input.criteria.some((c) => c.state === "not-counted")) skip("report not counted")
      else skip("no current report")
      return false
    }
    // A topic the user deleted is answered by the store ("deleted"); for any other, the limit per persona applies as for the rules.
    const have = new Map((await store.listAll(input.userId)).map((n) => [`${n.persona}:${n.topic}`, n]))
    if (have.get(`${note.persona}:${note.topic}`)?.deletedAt == null && capPerPersona([note], have).length === 0) {
      skip("persona limit")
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
