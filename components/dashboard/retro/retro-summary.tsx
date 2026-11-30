import { dashboardCopy } from "@/lib/copy"
import { formatLongDate } from "@/lib/dashboard/format-date"
import type { RetroView } from "@/lib/dashboard/types"
import type { FeedbackState } from "@/lib/retro/load"
import type { TeamRemark } from "@/lib/retro/remarks"
import type { RetroAction } from "@/lib/retro/view"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import { RetroAnswer } from "./retro-answer"
import { StartSprintButton } from "./start-sprint-button"

const { retro, nextStep } = dashboardCopy

type Props = { data: RetroView; sprintRunId: string; remarks: ReadonlyArray<TeamRemark>; workOnNext: string | null; feedback: FeedbackState; action: RetroAction }

/** Finished retro: summary, three tiles, timeline, one reply per teammate, Work on next, the optional feedback form, then Start Sprint 2 / View your work. */
export function RetroSummary({ data, sprintRunId, remarks, workOnNext, feedback, action }: Props) {
  const tiles = [
    { label: retro.tiles.closed, value: data.tiles.closed },
    { label: retro.tiles.tries, value: data.tiles.tries },
    { label: retro.tiles.questions, value: data.tiles.questions },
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
      <ul className="grid gap-3 sm:grid-cols-3">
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
      <div className="flex flex-col gap-4">
        {remarks.map((remark) => (
          <PersonaLine key={remark.persona} persona={remark.persona} text={remark.text} />
        ))}
      </div>
      {workOnNext ? (
        <section aria-labelledby="work-on-next" className="flex flex-col gap-2">
          <h3 id="work-on-next" className="text-h3 text-ink">
            {retro.workOnNext}
          </h3>
          <p className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4 text-body text-ink">
            <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-warning" />
            {workOnNext}
          </p>
        </section>
      ) : null}
      <RetroAnswer sprintRunId={sprintRunId} feedback={feedback}>
        {action.kind === "start-sprint" ? (
          <StartSprintButton />
        ) : action.repoUrl ? (
          <LinkButton href={action.repoUrl} external>
            {nextStep.viewWork}
          </LinkButton>
        ) : null}
      </RetroAnswer>
    </div>
  )
}
