import Link from "next/link"
import { Lock } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { MockTicket, TicketStatus } from "@/lib/mock"
import { TestsBadge } from "@/components/dashboard/shared/tests-badge"

const { board } = dashboardCopy

const COLUMNS: ReadonlyArray<{ status: TicketStatus; label: string }> = [
  { status: "todo", label: board.columns.todo },
  { status: "in-progress", label: board.columns.inProgress },
  { status: "in-review", label: board.columns.inReview },
  { status: "done", label: board.columns.done },
]

function CardBody({ ticket }: { ticket: MockTicket }) {
  return (
    <>
      <span className="font-mono text-mono-sm text-ink-muted">{ticket.code}</span>
      <span className="text-body-sm text-ink">{ticket.title}</span>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm border border-border px-2 py-1 text-caption text-ink-muted">
          {board.types[ticket.type]}
        </span>
        {ticket.tests ? <TestsBadge state={ticket.tests} /> : null}
      </span>
      {ticket.opensAfter ? (
        <span className="flex items-center gap-1 text-caption text-ink-muted">
          <Lock aria-hidden="true" strokeWidth={1.5} className="size-4" />
          {board.opensAfter} {ticket.opensAfter}
        </span>
      ) : null}
    </>
  )
}

const cardClass = "flex flex-col gap-2 rounded-md border border-border bg-surface p-3"

/** Four columns; no drag and drop. Locked tickets are not links. */
export function Board({ tickets }: { tickets: ReadonlyArray<MockTicket> }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {COLUMNS.map(({ status, label }) => {
        const items = tickets.filter((ticket) => ticket.status === status)
        return (
          <section key={status} aria-labelledby={`col-${status}`} className="flex flex-col gap-2">
            <h2 id={`col-${status}`} className="text-caption text-ink-muted">
              {label}
            </h2>
            <ul className="flex min-h-16 flex-col gap-2 rounded-md border border-dashed border-border p-2">
              {items.length === 0 ? <li className="text-body-sm text-ink-muted">{board.empty}</li> : null}
              {items.map((ticket) => (
                <li key={ticket.code}>
                  {ticket.opensAfter ? (
                    <div className={cardClass}>
                      <CardBody ticket={ticket} />
                    </div>
                  ) : (
                    <Link
                      href="/app/ticket"
                      className={`${cardClass} transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none`}
                    >
                      <CardBody ticket={ticket} />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
