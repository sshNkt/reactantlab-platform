import { copy } from "@/lib/copy"
import type { MockTicketDetail } from "./types"

/** Test data for the AI tip and the chat with Kai (not real yet). Texts: ТЗ "Тестовые данные" and the landing. */
export function mockTicketDetail(): MockTicketDetail {
  return {
    aiTip: "Paste the spec section into your assistant first, then ask for the edge cases before any code.",
    chat: {
      messagesLeft: 12,
      messages: [{ persona: "kai", text: copy.features.illustrations.kai }],
    },
  }
}
