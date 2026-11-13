import CircleCheck from "lucide-react/icons/circle-check"
import CircleDashed from "lucide-react/icons/circle-dashed"
import FileText from "lucide-react/icons/file-text"
import type { ReactNode } from "react"

import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { StatusLabel } from "@/components/landing/status-label"
import { copy } from "@/lib/copy"

// Server-rendered interface fragments for the steps of block 4.
// The client switcher only shows or hides them.

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-bg p-4 sm:p-6">
      {children}
    </div>
  )
}

function Speaker({ persona }: { persona: "ana" | "kai" | "noor" }) {
  const { name, role } = copy.personas[persona]
  return (
    <div className="flex items-center gap-2">
      <PersonaAvatar persona={persona} name={name} />
      <span className="text-h3 text-ink">{name}</span>
      <span className="text-body-sm text-ink-muted">{role}</span>
    </div>
  )
}

function Reply({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-border bg-surface p-4 text-body text-ink">
      {children}
    </p>
  )
}

export function StandupFragment() {
  return (
    <Frame>
      <Speaker persona="ana" />
      <Reply>{copy.how.standupLine}</Reply>
      <Reply>{copy.how.standupLine2}</Reply>
    </Frame>
  )
}

export function TicketFragment() {
  const { how, ticket } = copy
  return (
    <Frame>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-mono-sm text-ink-muted">{how.stepTicket}</span>
          <p className="text-h2 text-ink">{how.ticketTitle}</p>
        </div>
        <StatusLabel kind="inProgress" />
      </div>
      <p className="text-body text-ink">{how.ticketDescription}</p>
      <div className="flex flex-col gap-2">
        <p className="text-caption text-ink-muted">{ticket.criteriaLabel}</p>
        <ul className="flex flex-col gap-2">
          {how.ticketCriteria.map((text) => (
            <li key={text} className="flex items-start gap-2">
              <CircleDashed
                aria-hidden="true"
                strokeWidth={1.5}
                className="mt-1 size-4 shrink-0 text-ink-muted"
              />
              <span className="text-body text-ink">{text}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="flex items-center gap-2 text-body-sm text-ink-muted">
        <FileText aria-hidden="true" strokeWidth={1.5} className="size-4 shrink-0" />
        {how.ticketSpec}
      </p>
    </Frame>
  )
}

export function PullRequestFragment() {
  const { how } = copy
  return (
    <Frame>
      <div className="flex flex-col gap-1">
        <span className="text-mono-sm text-ink-muted">
          {how.stepBranch} <span aria-hidden="true">→</span>
          <span className="sr-only">into</span> {how.stepBase}
        </span>
        <p className="text-h2 text-ink">{how.prTitle}</p>
      </div>
      <p className="flex items-center gap-1 text-caption text-success">
        <CircleCheck aria-hidden="true" strokeWidth={1.5} className="size-4" />
        {how.stepPassedCount}
      </p>
      <ul className="flex flex-col gap-2">
        {how.ticketCriteria.map((text) => (
          <li key={text} className="flex items-start gap-2">
            <CircleCheck
              aria-hidden="true"
              strokeWidth={1.5}
              className="mt-1 size-4 shrink-0 text-success"
            />
            <span className="text-body text-ink">{text}</span>
          </li>
        ))}
      </ul>
    </Frame>
  )
}

export function ReviewFragment() {
  const { how } = copy
  return (
    <Frame>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusLabel kind="approved" />
        <span className="text-body-sm text-ink">{how.stepApprovedLine}</span>
      </div>
      <Speaker persona="ana" />
      <Reply>{how.reviewComment}</Reply>
    </Frame>
  )
}
