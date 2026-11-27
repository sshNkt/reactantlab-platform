import "server-only"
import { callAi, type CallAiParams, type CallAiResult } from "@/lib/ai/call-ai"
import { TICKET_LIMITS } from "@/lib/ai/config"
import { errorLine } from "@/lib/tickets/errors"
import { HISTORY_MAX_MESSAGES, MAX_MESSAGE_CHARS } from "./limits"
import { buildChatRequest } from "./prompt"
import type { ChatStore } from "./store"

export type SendOutcome =
  | { status: "ok"; userText: string; kaiText: string; messagesLeft: number }
  /** Input refused: empty, too long, not a string. */
  | { status: "invalid" }
  /** Not the user's ticket run, or it is locked. */
  | { status: "forbidden" }
  /** The ticket is Done (merged): its chat is read-only. Nothing is reserved or called. */
  | { status: "closed" }
  /** AI is off (no key): the chat does not exist. */
  | { status: "disabled" }
  | { status: "limit" }
  | { status: "budget" }
  /** Failure, timeout, too large a request, an answer of the stub, or another message of this ticket still in flight. The student's message is not kept. */
  | { status: "error" }

export type SendDeps = {
  store: ChatStore
  call: (params: CallAiParams) => Promise<CallAiResult>
  enabled: () => boolean
  log: { error(line: string): void }
}

export const defaultSendDeps = (store: ChatStore, enabled: () => boolean): SendDeps => ({ store, call: (p) => callAi(p), enabled, log: console })

/**
 * The pair is saved after a paid answer: one retry, and if that fails too the answer is still shown (the call is already
 * spent and journaled) and the log line names the journal row; only the code and the id are logged.
 */
async function saveExchange(deps: SendDeps, row: Parameters<ChatStore["addExchange"]>[0], callId: string): Promise<void> {
  try {
    await deps.store.addExchange(row)
  } catch {
    try {
      await deps.store.addExchange(row)
    } catch (error) {
      deps.log.error(`${errorLine("chat save failed", error, "chat")} call_id=${callId}`)
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** trim, not empty, at most MAX_MESSAGE_CHARS. */
export function cleanMessage(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  return text === "" || text.length > MAX_MESSAGE_CHARS ? null : text
}

const left = (used: number) => Math.max(TICKET_LIMITS.chat - used, 0)

/**
 * One message to Kai. Order: input -> chat exists -> ticket is the user's and not locked -> no other message in flight ->
 * context -> callAi (reserve, request, journal) -> save. The pair of messages is saved only after a real answer, so a failure
 * keeps nothing, and the limit (successful journal rows, counted by `reserve_ai_call`) is not spent by it.
 * Parallel sends of one ticket: a message is refused while another one is in flight (checked on the journal); the limit itself stays
 * exact however the calls race, because `reserve_ai_call` counts under one lock.
 */
export async function sendChatMessage(deps: SendDeps, input: { userId: string; ticketRunId: unknown; text: unknown }): Promise<SendOutcome> {
  const text = cleanMessage(input.text)
  if (text === null || typeof input.ticketRunId !== "string" || !UUID.test(input.ticketRunId)) return { status: "invalid" }
  if (!deps.enabled()) return { status: "disabled" }
  try {
    const ticket = await deps.store.getTicket(input.userId, input.ticketRunId)
    if (!ticket || ticket.status === "locked") return { status: "forbidden" }
    // Done = `ticket_runs.status === "done"`. Refused before the in-flight check, the context and callAi (reserve), so no budget is spent.
    if (ticket.status === "done") return { status: "closed" }
    if (await deps.store.hasChatInFlight(ticket.id)) return { status: "error" }
    const [voice, history] = await Promise.all([deps.store.getKaiVoice(), deps.store.listHistory(ticket.id, HISTORY_MAX_MESSAGES)])
    const request = buildChatRequest({ voice, ticket, history, message: text })
    const result = await deps.call({
      purpose: "chat",
      userId: input.userId,
      sprintRunId: ticket.sprintRunId,
      ticketRunId: ticket.id,
      ...request,
    })
    switch (result.kind) {
      case "limit":
        return { status: "limit" }
      case "budget":
        return { status: "budget" }
      case "ok": {
        // The stub's text ("[stub] AI is not configured.") is not an answer; with a key present it should not happen.
        if (result.provider === "stub") return { status: "error" }
        const kaiText = result.text.trim()
        await saveExchange(deps, { userId: input.userId, ticketRunId: ticket.id, userText: text, kaiText }, result.callId)
        return { status: "ok", userText: text, kaiText, messagesLeft: left(await deps.store.usedMessages(ticket.id)) }
      }
      default:
        // error, too_large, disabled, skipped
        return { status: "error" }
    }
  } catch (error) {
    deps.log.error(errorLine("chat message failed", error, "chat"))
    return { status: "error" }
  }
}
