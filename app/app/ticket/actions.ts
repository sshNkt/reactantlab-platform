"use server"

import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { getLiveSessionUserId } from "@/lib/account/gate"
import { chatEnabled } from "@/lib/chat/enabled"
import { defaultSendDeps, sendChatMessage } from "@/lib/chat/send"
import { createSupabaseChatStore } from "@/lib/chat/store"
import { errorLine } from "@/lib/tickets/errors"

/** What the browser gets: no ids, no provider data, only the state to show. */
export type SendChatState =
  | { status: "ok"; userText: string; kaiText: string; messagesLeft: number }
  /** `refused`: not a failure (invalid input, not the user's run, Done ticket, AI off): the client takes the message back. */
  | { status: "limit" | "budget" | "error" | "refused" }

/**
 * A message to Kai. The user comes from the session; the ticket run id and the text come from the browser and are checked on the
 * server (the run is the user's and not locked; text trimmed, not empty, at most MAX_MESSAGE_CHARS). Answers via `callAi`.
 * Server Actions: https://nextjs.org/docs/app/getting-started/mutating-data
 */
export async function sendKaiMessageAction(ticketRunId: string, text: string): Promise<SendChatState> {
  const userId = await getLiveSessionUserId()
  if (!userId) return { status: "error" }
  try {
    const result = await sendChatMessage(defaultSendDeps(createSupabaseChatStore(), () => chatEnabled()), { userId, ticketRunId, text })
    switch (result.status) {
      case "ok":
      case "limit":
      case "budget":
        return result
      case "invalid":
      case "forbidden":
      case "closed":
      case "disabled":
        // RL-32: refused, not failed: the client takes the message back (no Retry).
        return { status: "refused" }
      default:
        return { status: "error" }
    }
  } catch (error) {
    if (!(await logUnlessUserGone(error, userId, "chat"))) console.error(errorLine("chat action failed", error, "chat"))
    return { status: "error" }
  }
}
