import { Send } from "lucide-react"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { Button } from "@/components/ui/button"
import { copy, dashboardCopy } from "@/lib/copy"
import type { PersonaKey } from "@/lib/dashboard/types"

const { ticket } = dashboardCopy

export type ChatView = { messagesLeft: number; messages: ReadonlyArray<{ persona: PersonaKey; text: string }> }

/** Chat with Kai: messages, counter and an input. Sending is not wired up yet (disabled). */
export function KaiChat({ chat }: { chat: ChatView }) {
  const limitReached = chat.messagesLeft <= 0
  return (
    <section aria-label={ticket.askKai} className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <PersonaAvatar persona="kai" name={copy.personas.kai.name} className="size-6" />
        <span className="text-h3 text-ink">{copy.personas.kai.name}</span>
        <span className="text-body-sm text-ink-muted">{copy.personas.kai.role}</span>
      </div>
      <ul className="flex flex-col gap-2">
        {chat.messages.map((message) => (
          <li key={message.text} className="rounded-md bg-surface-raised p-3 text-body-sm text-ink">
            {message.text}
          </li>
        ))}
      </ul>
      {limitReached ? <p className="text-body-sm text-ink-muted">{ticket.chatLimit}</p> : null}
      <form className="flex items-center gap-2">
        <input
          type="text"
          disabled
          aria-label={ticket.chatPlaceholder}
          placeholder={ticket.chatPlaceholder}
          className="h-8 min-w-0 flex-1 rounded-sm border border-border-control bg-surface-raised px-3 text-body-sm text-ink placeholder:text-ink-subtle disabled:opacity-50"
        />
        <Button type="submit" size="icon" disabled aria-label={dashboardCopy.retro.send} title={dashboardCopy.retro.send}>
          <Send aria-hidden="true" strokeWidth={1.5} />
        </Button>
      </form>
      <p role="status" className="text-caption text-ink-muted">
        {chat.messagesLeft} {ticket.messagesLeft}
      </p>
    </section>
  )
}
