import { dashboardCopy } from "@/lib/copy"
import type { MockTicketDetail, TestsState } from "@/lib/mock"
import { TestsBadge } from "@/components/dashboard/shared/tests-badge"

type Props = { pr: MockTicketDetail["pr"]; tests: TestsState | null }

export function PrBlock({ pr, tests }: Props) {
  return (
    <section aria-labelledby="pr-title" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
      <h2 id="pr-title" className="text-caption text-ink-muted">
        {dashboardCopy.ticket.pullRequest}
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a
          href={pr.href}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-sm font-mono text-mono text-primary underline-offset-4 hover:underline"
        >
          {dashboardCopy.ticket.prLabel(pr.number)}
        </a>
        <span className="font-mono text-mono-sm text-ink-muted">{pr.branch}</span>
        {tests ? <TestsBadge state={tests} /> : null}
      </div>
    </section>
  )
}
