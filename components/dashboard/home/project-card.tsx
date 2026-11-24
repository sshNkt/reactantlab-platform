import Link from "next/link"
import { ExternalLink } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { UiStatus } from "@/lib/dashboard/ticket-view"
import { TicketStatusLabel } from "@/components/dashboard/shared/ticket-status-label"

const { home } = dashboardCopy
const linkClass = "rounded-sm text-primary underline-offset-4 hover:underline"

type Props = {
  /** Sprint number and current day (`sprint_runs.current_day`). */
  sprint: { position: number; day: number }
  tickets: ReadonlyArray<{ code: string; status: UiStatus }>
  repo: string
  repoUrl: string | null
}

/** Home project card: sprint, three tickets with statuses (no percentages), day, links. */
export function ProjectCard({ sprint, tickets, repo, repoUrl }: Props) {
  return (
    <section aria-labelledby="project-title" className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-col gap-1">
        <h2 id="project-title" className="text-h2 text-ink">
          {home.project}
        </h2>
        <p className="flex flex-wrap items-center gap-x-2 text-body-sm text-ink-muted">
          {home.repository}
          {repoUrl ? (
            <a href={repoUrl} target="_blank" rel="noopener noreferrer" className={`${linkClass} inline-flex items-center gap-1 font-mono text-mono-sm`}>
              {repo}
              <ExternalLink aria-hidden="true" strokeWidth={1.5} className="size-3" />
            </a>
          ) : (
            <span className="font-mono text-mono-sm text-ink">{repo}</span>
          )}
        </p>
      </div>
      {/* Sprint name and goal exist only as approved copy for sprint 1; later sprints show them once their texts are approved. */}
      {sprint.position === 1 ? (
        <div className="flex flex-col gap-1">
          <p className="text-body text-ink">{home.sprint}</p>
          <p className="text-body-sm text-ink-muted">{home.goal}</p>
        </div>
      ) : null}
      <ul className="grid gap-2 sm:grid-cols-3">
        {tickets.map((ticket) => (
          <li key={ticket.code} className="flex flex-col gap-1 rounded-md border border-border bg-bg p-3">
            <span className="font-mono text-mono-sm text-ink-muted">{ticket.code}</span>
            <TicketStatusLabel status={ticket.status} />
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap items-center gap-x-3 text-body-sm text-ink-muted">
        <span className="font-mono text-mono-sm text-ink">
          {home.day} {sprint.day}
        </span>
        <Link href="/app/board" className={linkClass}>
          {home.board}
        </Link>
        <span aria-hidden="true">·</span>
        <Link href="/app/project" className={linkClass}>
          {home.projectSpec}
        </Link>
      </p>
    </section>
  )
}
