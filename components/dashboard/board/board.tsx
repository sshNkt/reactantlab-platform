import Link from "next/link"
import { Lock } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import { COLUMN_ORDER, type BoardCard, type BoardColumn } from "@/lib/dashboard/ticket-view"
import { TestsBadge } from "@/components/dashboard/shared/tests-badge"

const { board } = dashboardCopy

const LABELS: Record<BoardColumn, string> = {
  todo: board.columns.todo,
  "in-progress": board.columns.inProgress,
  "in-review": board.columns.inReview,
  done: board.columns.done,
}

function CardBody({ ticket }: { ticket: BoardCard }) {
  return (
    <>
      <span className="font-mono text-mono-sm text-ink-muted">{ticket.code}</span>
      <span className="text-body-sm text-ink">{ticket.title}</span>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm border border-border px-2 py-1 text-caption text-ink-muted">
          {board.types[ticket.type]}
        </span>
        {ticket.tests ? <TestsBadge state={ticket.tests} hard={ticket.testsHard} /> : null}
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

/** Four columns; no drag and drop. A card opens its ticket page; locked tickets are not links (as in P4). */
export function Board({ tickets }: { tickets: ReadonlyArray<BoardCard> }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {COLUMN_ORDER.map((column) => {
        const items = tickets.filter((ticket) => ticket.column === column)
        return (
          <section key={column} aria-labelledby={`col-${column}`} className="flex flex-col gap-2">
            <h2 id={`col-${column}`} className="text-caption text-ink-muted">
              {LABELS[column]}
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
                      href={`/app/ticket?ticket=${ticket.code}`}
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
