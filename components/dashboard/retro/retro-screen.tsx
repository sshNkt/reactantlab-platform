import { dashboardCopy } from "@/lib/copy"
import { formatLongDate } from "@/lib/dashboard/format-date"
import type { MockRetro } from "@/lib/mock"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import { Button } from "@/components/ui/button"
import { FeedbackForm } from "./feedback-form"

const { retro } = dashboardCopy

export function RetroScreen({ data }: { data: MockRetro }) {
  const tiles = [
    { label: retro.tiles.closed, value: data.tiles.closed },
    { label: retro.tiles.tries, value: data.tiles.tries },
    { label: retro.tiles.questions, value: data.tiles.questions },
  ]
  return (
    <div className="flex max-w-ticket flex-col gap-8">
      <PageTitle>{dashboardCopy.nav.retro}</PageTitle>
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
            {dashboardCopy.home.day} {item.day} · {item.ticket} {retro.merged}, {item.tries}{" "}
            {item.tries === 1 ? retro.try : retro.tries}
          </li>
        ))}
      </ol>
      {data.remarks && data.remarks.length > 0 ? (
        <ul className="flex flex-col gap-4">
          {data.remarks.map((line) => (
            <li key={line.persona}>
              <PersonaLine persona={line.persona} text={line.text} />
            </li>
          ))}
        </ul>
      ) : null}
      <section aria-labelledby="work-next-title" className="flex flex-col gap-1 rounded-md border border-border bg-surface p-4">
        <h2 id="work-next-title" className="text-caption text-ink-muted">
          {retro.workOnNext}
        </h2>
        <p className="text-body text-ink">{data.workOnNext}</p>
      </section>
      <FeedbackForm />
      <div>
        {/* Not wired up yet: sprint 2 does not exist in the mock. */}
        <Button type="button" disabled>
          {retro.startSprint2}
        </Button>
      </div>
    </div>
  )
}
