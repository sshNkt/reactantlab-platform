import { describe, expect, it } from "vitest"
import {
  asView,
  begin,
  canRetry,
  canSend,
  failed,
  initialChatState,
  settle,
  shownMessages,
  type ChatState,
  type Outcome,
  type Unsent,
} from "@/lib/chat/client-state"

const OLD = [{ id: "0", role: "kai" as const, text: "Hi" }]
const start = (): ChatState => initialChatState(OLD, 5)
const msg: Unsent = { id: "u1", text: "Why is it red?" }
const ok: Outcome = { status: "ok", userText: "Why is it red?", kaiText: "Check the spec.", messagesLeft: 4 }

describe("chat client state", () => {
  it("shows the message at once and keeps the counter", () => {
    const view = begin(asView(start()), msg)
    expect(view.sending).toEqual(msg)
    expect(view.messagesLeft).toBe(5)
    expect(shownMessages(view).at(-1)).toMatchObject({ id: "u1", role: "user", delivery: "sending" })
    expect(canSend(view, "next")).toBe(false)
  })

  it("ok: a pair replaces the optimistic message, no duplicates, same key", () => {
    const { state, restore } = settle(start(), msg, ok)
    expect(restore).toBeNull()
    expect(state.messages.map((m) => m.id)).toEqual(["0", "u1", "ku1"])
    expect(state.messagesLeft).toBe(4)
    const shown = shownMessages(asView(state))
    expect(shown.filter((m) => m.text === msg.text)).toHaveLength(1)
    expect(shown.every((m) => m.delivery === "sent")).toBe(true)
  })

  it("error: kept as unsent, counter unchanged, Retry possible", () => {
    const { state, restore } = settle(start(), msg, { status: "error" })
    expect(restore).toBeNull()
    expect(state.unsent).toEqual(msg)
    expect(state.problem).toBe("error")
    expect(state.messagesLeft).toBe(5)
    expect(shownMessages(asView(state)).at(-1)).toMatchObject({ delivery: "unsent", text: msg.text })
    expect(canRetry(asView(state))).toBe(true)
  })

  it("a thrown call counts as an error", () => {
    expect(settle(start(), msg, failed).state.unsent).toEqual(msg)
  })

  it("Retry sends the same text again with the indicator, then ok leaves one pair", () => {
    const failedState = settle(start(), msg, { status: "error" }).state
    const view = begin(asView(failedState), failedState.unsent!)
    expect(view.unsent).toBeNull()
    expect(view.problem).toBeNull()
    expect(view.sending).toEqual(msg)
    expect(canRetry(view)).toBe(false)
    const { state } = settle(failedState, msg, ok)
    expect(state.unsent).toBeNull()
    expect(state.messages.filter((m) => m.role === "user")).toHaveLength(1)
    expect(state.messagesLeft).toBe(4)
  })

  it("error after Retry stays unsent", () => {
    const first = settle(start(), msg, { status: "error" }).state
    const second = settle(first, msg, { status: "error" }).state
    expect(second.unsent).toEqual(msg)
    expect(second.messages).toEqual(OLD)
  })

  it("limit after Retry takes the message back and zeroes the counter", () => {
    const first = settle(start(), msg, { status: "error" }).state
    const { state, restore } = settle(first, msg, { status: "limit" })
    expect(restore).toBe(msg.text)
    expect(state.unsent).toBeNull()
    expect(state.messagesLeft).toBe(0)
    expect(state.problem).toBe("limit")
    expect(canSend(asView(state), "x")).toBe(false)
  })

  it("budget takes the message back, counter stays", () => {
    const { state, restore } = settle(start(), msg, { status: "budget" })
    expect(restore).toBe(msg.text)
    expect(state.unsent).toBeNull()
    expect(state.messagesLeft).toBe(5)
    expect(state.problem).toBe("budget")
    expect(canSend(asView(state), "x")).toBe(false)
  })

  it("refused takes the message back with the error line", () => {
    const { state, restore } = settle(start(), msg, { status: "refused" })
    expect(restore).toBe(msg.text)
    expect(state.unsent).toBeNull()
    expect(state.problem).toBe("error")
    expect(state.messages).toEqual(OLD)
    expect(shownMessages(asView(state))).toHaveLength(1)
  })

  it("a new message drops the unsent one", () => {
    const unsent = settle(start(), msg, { status: "error" }).state
    const next: Unsent = { id: "u2", text: "Another" }
    const view = begin(asView(unsent), next)
    const shown = shownMessages(view)
    expect(shown.map((m) => m.id)).toEqual(["0", "u2"])
    const { state } = settle(unsent, next, ok)
    expect(state.unsent).toBeNull()
  })

  it("canSend needs text, nothing in flight and a free counter", () => {
    expect(canSend(asView(start()), "  ")).toBe(false)
    expect(canSend(asView(start()), "hi")).toBe(true)
    expect(canSend(asView(initialChatState([], 0)), "hi")).toBe(false)
  })
})
