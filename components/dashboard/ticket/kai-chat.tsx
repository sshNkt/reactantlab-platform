"use client"

import { Loader2, RotateCw, Send } from "lucide-react"
import { startTransition, useEffect, useId, useMemo, useOptimistic, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import { sendKaiMessageAction } from "@/app/app/ticket/actions"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { Button } from "@/components/ui/button"
import {
  asView,
  begin,
  canRetry,
  canSend as canSendNow,
  failed,
  initialChatState,
  isBlocked,
  settle,
  shownMessages,
  type ChatMessage,
  type LiveView,
  type Outcome,
  type Unsent,
} from "@/lib/chat/client-state"
import { MAX_MESSAGE_CHARS } from "@/lib/chat/limits"
import { copy, dashboardCopy } from "@/lib/copy"
import { AskKaiDialog } from "./ask-kai-dialog"

const { ticket } = dashboardCopy

export type { ChatMessage }
export type ChatView = { messages: ReadonlyArray<ChatMessage>; messagesLeft: number }

type PanelProps = {
  view: LiveView
  text: string
  /** Done ticket: history only, no field, no button, no counter. */
  closed: boolean
  onText: (value: string) => void
  onSubmit: () => void
  onRetry: () => void
}

/** The chat itself: header, messages, notice, form, counter. Presentational; the state lives in KaiChat (shared by the desktop and the mobile copy). */
function ChatPanel({ view, text, closed, onText, onSubmit, onRetry }: PanelProps) {
  const fieldId = useId()
  const endRef = useRef<HTMLLIElement>(null)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const messages = shownMessages(view)
  const pending = view.sending !== null
  const { messagesLeft, problem } = view
  const limitReached = messagesLeft <= 0 || problem === "limit"
  const blocked = isBlocked(view)
  const canSend = canSendNow(view, text)

  useEffect(() => {
    // No smooth scrolling: it would ignore prefers-reduced-motion.
    endRef.current?.scrollIntoView({ block: "nearest" })
  }, [messages.length, pending])

  // Focus stays in the field of this panel (there are two panels) after Send and after Retry, whose button goes away.
  const send = () => {
    onSubmit()
    fieldRef.current?.focus()
  }
  const retry = () => {
    onRetry()
    fieldRef.current?.focus()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (canSend) send()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend) send()
    }
  }

  return (
    <section aria-label={ticket.askKai} className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <PersonaAvatar persona="kai" name={copy.personas.kai.name} className="size-6" />
        <span className="text-h3 text-ink">{copy.personas.kai.name}</span>
        <span className="text-body-sm text-ink-muted">{copy.personas.kai.role}</span>
      </div>
      {messages.length === 0 ? (
        closed ? null : <p className="text-body-sm text-ink-muted">{ticket.chatEmpty}</p>
      ) : (
        <ol role="log" aria-label={ticket.askKai} className="flex max-h-72 flex-col gap-2 overflow-y-auto">
          {messages.map((message) => (
            <li
              key={message.id}
              className={
                message.role === "kai"
                  ? "rounded-md bg-surface-raised p-3 text-body-sm whitespace-pre-wrap text-ink"
                  : "ml-6 rounded-md bg-accent-subtle p-3 text-body-sm whitespace-pre-wrap text-ink"
              }
            >
              {message.text}
              {message.delivery === "unsent" ? (
                <span className="mt-2 flex items-center gap-2">
                  <span className="text-caption text-danger">{ticket.notSent}</span>
                  <Button type="button" variant="ghost" size="sm" disabled={!canRetry(view)} onClick={retry}>
                    <RotateCw aria-hidden="true" strokeWidth={1.5} />
                    {ticket.retry}
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
          <li ref={endRef} aria-hidden="true" />
        </ol>
      )}
      {/* The region is always mounted so that the line is announced once, when it appears. */}
      <p aria-live="polite" className="sr-only">
        {pending ? ticket.kaiTyping : ""}
      </p>
      {pending ? (
        <p aria-hidden="true" className="text-caption text-ink-muted motion-safe:animate-pulse">
          {ticket.kaiTyping}
        </p>
      ) : null}
      {closed ? (
        <p className="text-body-sm text-ink-muted">{ticket.chatClosed}</p>
      ) : (
        <>
          {limitReached ? <p className="text-body-sm text-ink-muted">{ticket.chatLimit}</p> : null}
          {problem === "budget" ? <p className="text-body-sm text-ink-muted">{ticket.aiOffline}</p> : null}
          {problem === "error" ? (
            <p role="alert" className="text-body-sm text-danger">
              {ticket.chatError}
            </p>
          ) : null}
          <form onSubmit={submit} aria-busy={pending} className="flex items-end gap-2">
            <textarea
              id={fieldId}
              ref={fieldRef}
              rows={2}
              value={text}
              maxLength={MAX_MESSAGE_CHARS}
              disabled={blocked}
              aria-label={ticket.chatPlaceholder}
              placeholder={ticket.chatPlaceholder}
              onChange={(event) => onText(event.target.value)}
              onKeyDown={onKeyDown}
              className="min-h-10 min-w-0 flex-1 resize-none rounded-sm border border-border-control bg-surface-raised px-3 py-2 text-body-sm text-ink placeholder:text-ink-subtle disabled:opacity-50"
            />
            <Button type="submit" size="icon" disabled={!canSend} aria-label={dashboardCopy.retro.send} title={dashboardCopy.retro.send}>
              {pending ? <Loader2 aria-hidden="true" strokeWidth={1.5} className="animate-spin motion-reduce:animate-none" /> : <Send aria-hidden="true" strokeWidth={1.5} />}
            </Button>
          </form>
          <p role="status" className="text-caption text-ink-muted">
            {messagesLeft} {ticket.messagesLeft}
          </p>
        </>
      )}
    </section>
  )
}

/**
 * Chat with Kai. One state, two views of it: the sticky column from lg up, a corner button + full-screen dialog below.
 * The message is shown at once (`useOptimistic` inside a transition) with "Kai is typing…" under it; the confirmed state
 * is folded from the server outcome (lib/chat/client-state.ts). An error keeps the message with "Not sent." and Retry;
 * a refusal (limit, budget, closed, invalid) takes it back into the field. The counter changes only with an answer.
 * https://react.dev/reference/react/useOptimistic · https://react.dev/reference/react/startTransition
 * Without a key the screen does not render this component at all.
 */
export function KaiChat({ ticketRunId, initial, closed = false }: { ticketRunId: string; initial: ChatView; closed?: boolean }) {
  const [state, setState] = useState(() => initialChatState(initial.messages, initial.messagesLeft))
  const [view, addOptimistic] = useOptimistic(useMemo(() => asView(state), [state]), (current: LiveView, message: Unsent) => begin(current, message))
  const [text, setText] = useState("")
  const latest = useRef(state)
  const sending = useRef(false)

  function send(message: Unsent) {
    if (sending.current) return
    sending.current = true
    startTransition(async () => {
      addOptimistic(message)
      let outcome: Outcome
      try {
        outcome = await sendKaiMessageAction(ticketRunId, message.text)
      } catch {
        // The network or the server failed: the same as an error of Kai.
        outcome = failed
      }
      const settled = settle(latest.current, message, outcome)
      latest.current = settled.state
      // A state update after `await` needs its own transition, so that it lands before the optimistic copy is dropped.
      startTransition(() => {
        setState(settled.state)
        const restore = settled.restore
        // If the student typed a new text while the message was on its way, the refused one is not put back (intended).
        if (restore !== null) setText((now) => (now === "" ? restore : now))
      })
      sending.current = false
    })
  }

  const onSubmit = () => {
    if (!canSendNow(view, text)) return
    const message = { id: `u${Date.now()}`, text: text.trim() }
    setText("")
    send(message)
  }
  const onRetry = () => {
    if (state.unsent && canRetry(view)) send(state.unsent)
  }

  const panel = { view, text, closed, onText: setText, onSubmit, onRetry }
  return (
    <>
      <div className="hidden lg:block">
        <ChatPanel {...panel} />
      </div>
      <AskKaiDialog>
        <ChatPanel {...panel} />
      </AskKaiDialog>
    </>
  )
}
