"use client"

import { Loader2, Send } from "lucide-react"
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import { sendKaiMessageAction } from "@/app/app/ticket/actions"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { Button } from "@/components/ui/button"
import { MAX_MESSAGE_CHARS } from "@/lib/chat/limits"
import { copy, dashboardCopy } from "@/lib/copy"
import { AskKaiDialog } from "./ask-kai-dialog"

const { ticket } = dashboardCopy

export type ChatMessage = { id: string; role: "user" | "kai"; text: string }
export type ChatView = { messages: ReadonlyArray<ChatMessage>; messagesLeft: number }
type Problem = "error" | "limit" | "budget" | null

type PanelProps = {
  messages: ReadonlyArray<ChatMessage>
  messagesLeft: number
  text: string
  pending: boolean
  problem: Problem
  /** Done ticket: history only, no field, no button, no counter. */
  closed: boolean
  onText: (value: string) => void
  onSubmit: () => void
}

/** The chat itself: header, messages, notice, form, counter. Presentational; the state lives in KaiChat (shared by the desktop and the mobile copy). */
function ChatPanel({ messages, messagesLeft, text, pending, problem, closed, onText, onSubmit }: PanelProps) {
  const fieldId = useId()
  const endRef = useRef<HTMLLIElement>(null)
  const limitReached = messagesLeft <= 0 || problem === "limit"
  const blocked = limitReached || problem === "budget"
  const canSend = !pending && !blocked && text.trim() !== ""

  useEffect(() => {
    // No smooth scrolling: it would ignore prefers-reduced-motion.
    endRef.current?.scrollIntoView({ block: "nearest" })
  }, [messages.length])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (canSend) onSubmit()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend) onSubmit()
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
            </li>
          ))}
          <li ref={endRef} aria-hidden="true" />
        </ol>
      )}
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
              rows={2}
              value={text}
              maxLength={MAX_MESSAGE_CHARS}
              disabled={blocked}
              readOnly={pending}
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
 * A message goes to the server action and is shown only with Kai's answer; on a failure the text stays in the field and nothing is kept.
 * Without a key the screen does not render this component at all.
 */
export function KaiChat({ ticketRunId, initial, closed = false }: { ticketRunId: string; initial: ChatView; closed?: boolean }) {
  const [messages, setMessages] = useState<ReadonlyArray<ChatMessage>>(initial.messages)
  const [messagesLeft, setMessagesLeft] = useState(initial.messagesLeft)
  const [text, setText] = useState("")
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<Problem>(null)
  const sending = useRef(false)

  async function submit() {
    if (sending.current) return
    sending.current = true
    setPending(true)
    setProblem(null)
    try {
      const result = await sendKaiMessageAction(ticketRunId, text)
      if (result.status === "ok") {
        const stamp = Date.now()
        setMessages((list) => [
          ...list,
          { id: `u${stamp}`, role: "user", text: result.userText },
          { id: `k${stamp}`, role: "kai", text: result.kaiText },
        ])
        setMessagesLeft(result.messagesLeft)
        setText("")
      } else {
        if (result.status === "limit") setMessagesLeft(0)
        setProblem(result.status)
      }
    } catch {
      // The network or the server failed: same line as an error of Kai.
      setProblem("error")
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  const panel = { messages, messagesLeft, text, pending, problem, closed, onText: setText, onSubmit: () => void submit() }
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
