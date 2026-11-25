import { dashboardCopy } from "@/lib/copy"
import { formatLongDate } from "@/lib/dashboard/format-date"
import type { RetroView } from "@/lib/dashboard/types"
import type { FeedbackState } from "@/lib/retro/load"
import type { RetroAction } from "@/lib/retro/view"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { AnswerFocus } from "./answer-focus"
import { FeedbackForm } from "./feedback-form"
import { StartSprintButton } from "./start-sprint-button"

const { retro, nextStep } = dashboardCopy

type Props = { data: RetroView; sprintRunId: string; feedback: FeedbackState; action: RetroAction }

/** Finished retro: summary, two tiles, timeline, the optional feedback form, then Start Sprint 2 / View your work. */
export function RetroSummary({ data, sprintRunId, feedback, action }: Props) {
  const tiles = [
    { label: retro.tiles.closed, value: data.tiles.closed },
    { label: retro.tiles.tries, value: data.tiles.tries },
  ]
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-1">
        <h2 className="text-h2 text-ink">
          {retro.sprint} {data.sprint} · {data.name} — {retro.shipped}
        </h2>
        <p className="text-body-sm text-ink-muted">
          <time dateTime={data.date}>{formatLongDate(data.date)}</time> · {retro.duration(data.days)}
        </p>
      </header>
      <ul className="grid gap-3 sm:grid-cols-2">
        {tiles.map((tile) => (
          <li key={tile.label} className="flex flex-col gap-1 rounded-md border border-border bg-surface p-4">
            <span className="text-h1 text-ink">{tile.value}</span>
            <span className="text-body-sm text-ink-muted">{tile.label}</span>
          </li>
        ))}
      </ul>
      <ol className="flex flex-col gap-2">
        {data.timeline.map((item) => (
          <li key={item.ticket} className="font-mono text-mono text-ink">
            {dashboardCopy.home.day} {item.day} · {item.ticket} {retro.merged}, {retro.tries(item.tries)}
          </li>
        ))}
      </ol>
      {feedback === "none" ? (
        <FeedbackForm sprintRunId={sprintRunId} />
      ) : (
        <AnswerFocus>
          {feedback === "sent" ? (
            <p role="status" className="text-body text-ink">
              {retro.thanks}
            </p>
          ) : null}
          <div>
            {action.kind === "start-sprint" ? (
              <StartSprintButton />
            ) : action.repoUrl ? (
              <LinkButton href={action.repoUrl} external>
                {nextStep.viewWork}
              </LinkButton>
            ) : null}
          </div>
        </AnswerFocus>
      )}
    </div>
  )
}
