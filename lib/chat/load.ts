import "server-only"
import { TICKET_LIMITS } from "@/lib/ai/config"
import type { ChatStore } from "./store"

export type ChatMessageView = { id: string; role: "user" | "kai"; text: string }
export type ChatViewData = { messages: ChatMessageView[]; messagesLeft: number }

/** What the ticket screen shows: the messages of the ticket and the messages left. */
export async function loadChatView(store: ChatStore, userId: string, ticketRunId: string): Promise<ChatViewData> {
  const [history, used] = await Promise.all([store.listHistory(userId, ticketRunId, 200), store.usedMessages(userId, ticketRunId)])
  return {
    messages: history.map((m, i) => ({ id: `${i}`, role: m.role, text: m.content })),
    messagesLeft: Math.max(TICKET_LIMITS.chat - used, 0),
  }
}
