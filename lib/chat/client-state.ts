/**
 * RL-32: the client state of the chat with Kai as pure functions (no React, no server code).
 * `ChatState` is what is certain (the server answered); `begin` shows a message at once (used as the `useOptimistic` reducer);
 * `settle` folds the server outcome into the state. The counter is changed only by an answer of the server.
 */

export type ChatMessage = { id: string; role: "user" | "kai"; text: string }
export type Problem = "error" | "limit" | "budget" | null

/** A message that did not go through (error): kept with the mark and Retry. */
export type Unsent = { id: string; text: string }

export type ChatState = {
  messages: ReadonlyArray<ChatMessage>
  messagesLeft: number
  unsent: Unsent | null
  problem: Problem
}

/** The state plus the message that is on its way (set only in the optimistic copy). */
export type LiveView = ChatState & { sending: Unsent | null }

import type { SendChatState } from "@/app/app/ticket/actions"

/** One source: what the server action returns. */
export type Outcome = SendChatState

export type Shown = ChatMessage & { delivery: "sent" | "sending" | "unsent" }

export const initialChatState = (messages: ReadonlyArray<ChatMessage>, messagesLeft: number): ChatState => ({
  messages,
  messagesLeft,
  unsent: null,
  problem: null,
})

export const asView = (state: ChatState): LiveView => ({ ...state, sending: null })

/** The message goes out (new or Retry): shown at once; a hanging unsent message is dropped; the counter is not touched. */
export function begin(state: ChatState | LiveView, message: Unsent): LiveView {
  return { messages: state.messages, messagesLeft: state.messagesLeft, unsent: null, problem: null, sending: message }
}

/** The number in the view stays when Kai answers; `restore` is the text to put back into the field (null = nothing). */
export type Settled = { state: ChatState; restore: string | null }

export function settle(state: ChatState, message: Unsent, outcome: Outcome): Settled {
  const base = { messages: state.messages, messagesLeft: state.messagesLeft }
  switch (outcome.status) {
    case "ok":
      return {
        state: {
          messages: [
            ...base.messages,
            { id: message.id, role: "user", text: outcome.userText },
            { id: `k${message.id}`, role: "kai", text: outcome.kaiText },
          ],
          messagesLeft: outcome.messagesLeft,
          unsent: null,
          problem: null,
        },
        restore: null,
      }
    case "error":
      return { state: { ...base, unsent: message, problem: "error" }, restore: null }
    case "limit":
      return { state: { ...base, messagesLeft: 0, unsent: null, problem: "limit" }, restore: message.text }
    case "budget":
      return { state: { ...base, unsent: null, problem: "budget" }, restore: message.text }
    default:
      // refused: the message is taken back, the line is the one of an error.
      return { state: { ...base, unsent: null, problem: "error" }, restore: message.text }
  }
}

/** A failure of the call itself (network, exception) is the same as an error of Kai. */
export const failed: Outcome = { status: "error" }

/** The list to draw: the confirmed messages, then the one on its way or the unsent one. */
export function shownMessages(view: LiveView): ReadonlyArray<Shown> {
  const sent: Shown[] = view.messages.map((m) => ({ ...m, delivery: "sent" }))
  if (view.sending) return [...sent, { id: view.sending.id, role: "user", text: view.sending.text, delivery: "sending" }]
  if (view.unsent) return [...sent, { id: view.unsent.id, role: "user", text: view.unsent.text, delivery: "unsent" }]
  return sent
}

export const isBlocked = (view: Pick<LiveView, "messagesLeft" | "problem">): boolean =>
  view.messagesLeft <= 0 || view.problem === "limit" || view.problem === "budget"

/** Send / Retry are possible: nothing in flight, not blocked. */
export const canSend = (view: LiveView, text: string): boolean => view.sending === null && !isBlocked(view) && text.trim() !== ""
export const canRetry = (view: LiveView): boolean => view.sending === null && view.unsent !== null && !isBlocked(view)
