import Link from "next/link"
import { dashboardCopy } from "@/lib/copy"
import { formatRelativeTime } from "@/lib/dashboard/relative-time"
import { MOCK_NOW, type FeedEvent } from "@/lib/mock"

const { home } = dashboardCopy
const FEED_LIMIT = 8
const rowClass =
  "flex min-h-10 items-baseline justify-between gap-4 rounded-sm px-2 py-2 text-body-sm text-ink transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none"

function Row({ event }: { event: FeedEvent }) {
  const content = (
    <>
      <span className="min-w-0">{event.text}</span>
      <time dateTime={event.at} className="shrink-0 text-caption text-ink-muted">
        {formatRelativeTime(event.at, MOCK_NOW)}
      </time>
    </>
  )
  return event.href.startsWith("/") ? (
    <Link href={event.href} className={rowClass}>
      {content}
    </Link>
  ) : (
    <a href={event.href} target="_blank" rel="noopener noreferrer" className={rowClass}>
      {content}
    </a>
  )
}

/** Last 8 events, no pagination; every row links to a ticket or a PR. */
export function ActivityFeed({ events }: { events: ReadonlyArray<FeedEvent> }) {
  return (
    <section aria-labelledby="activity-title" className="flex flex-col gap-2">
      <h2 id="activity-title" className="text-h3 text-ink">
        {home.activityTitle}
      </h2>
      {events.length === 0 ? (
        <p className="rounded-md border border-border bg-surface p-4 text-body-sm text-ink-subtle">{home.activityEmpty}</p>
      ) : (
        <ul className="flex flex-col rounded-md border border-border bg-surface p-1">
          {events.slice(0, FEED_LIMIT).map((event) => (
            <li key={event.id}>
              <Row event={event} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
