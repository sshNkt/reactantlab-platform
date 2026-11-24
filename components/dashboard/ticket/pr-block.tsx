import { dashboardCopy } from "@/lib/copy"
import type { TestsState } from "@/lib/dashboard/ticket-view"
import { TestsBadge } from "@/components/dashboard/shared/tests-badge"

type Props = { number: number; href: string | null; branch: string; tests: TestsState | null; testsHard: boolean; merged: boolean }

/** Pull request: link, branch, state (the tests badge). State: Open or Merged (a PR closed without merge is unlinked). */
export function PrBlock({ number, href, branch, tests, testsHard, merged }: Props) {
  const label = dashboardCopy.ticket.prLabel(number)
  return (
    <section aria-labelledby="pr-title" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
      <h2 id="pr-title" className="text-caption text-ink-muted">
        {dashboardCopy.ticket.pullRequest}
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm font-mono text-mono text-primary underline-offset-4 hover:underline"
          >
            {label}
          </a>
        ) : (
          <span className="font-mono text-mono text-ink">{label}</span>
        )}
        <span className="font-mono text-mono-sm text-ink-muted">{branch}</span>
        <span className="rounded-sm border border-border px-2 py-1 text-caption text-ink-muted">
          {merged ? dashboardCopy.ticket.prState.merged : dashboardCopy.ticket.prState.open}
        </span>
        {tests ? <TestsBadge state={tests} hard={testsHard} /> : null}
      </div>
    </section>
  )
}
