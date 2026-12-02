import Link from "next/link"
import { linkClass } from "@/components/dashboard/shared/inline-text"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { dashboardCopy } from "@/lib/copy"

const { emptyBefore, emptyLink, emptyAfter } = dashboardCopy.ticket

/** Ticket screen before the project starts: the title and a pointer to Home, where it starts (RL-07). */
export function TicketEmpty() {
  return (
    <div className="flex flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.ticket}</PageTitle>
      <p className="max-w-prose text-body text-ink-muted">
        {emptyBefore}
        <Link href="/app" className={linkClass}>
          {emptyLink}
        </Link>
        {emptyAfter}
      </p>
    </div>
  )
}
