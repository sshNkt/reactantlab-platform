import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import { formatLongDate } from "@/lib/dashboard/format-date"
import type { StandupView } from "@/lib/dashboard/types"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import { StandupThread } from "./standup-thread"
import { TeamIntro, showTeamIntro } from "./team-intro"

const { standup } = dashboardCopy

const headline = (item: { day: number; sprint: number }) => `${standup.title} · ${standup.day} ${item.day} · ${standup.sprint} ${item.sprint}`

type Props = {
  /** Day and sprint of the user's run (real data), or null before the project starts. */
  position: { day: number; sprint: number } | null
  /** Today's standup; null until standups exist (RL-10). */
  today: StandupView | null
  earlier: ReadonlyArray<StandupView>
}

export function StandupScreen({ position, today, earlier }: Props) {
  return (
    <div className="flex max-w-prose flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.standup}</PageTitle>
      {today ? (
        <>
          <header className="flex flex-col gap-1">
            <h2 className="text-h3 text-ink">{headline(today)}</h2>
            <time dateTime={today.date} className="text-body-sm text-ink-muted">
              {formatLongDate(today.date)}
            </time>
          </header>
          {showTeamIntro(today) ? <TeamIntro /> : null}
          <StandupThread lines={today.lines} />
        </>
      ) : (
        <>
          {position ? <h2 className="text-h3 text-ink">{headline(position)}</h2> : null}
          <p className="text-body text-ink-muted">{standup.empty}</p>
        </>
      )}
      <div>
        <LinkButton href="/app/ticket">{standup.openTicket}</LinkButton>
      </div>
      {earlier.length > 0 ? (
        <Accordion>
          <AccordionItem value="earlier">
            <AccordionTrigger>{standup.earlier}</AccordionTrigger>
            <AccordionContent className="flex flex-col gap-6">
              {earlier.map((item) => (
                <section key={item.id} className="flex flex-col gap-3">
                  <h3 className="text-body-sm text-ink-muted">
                    {headline(item)} · {formatLongDate(item.date)}
                  </h3>
                  {item.lines.map((line) => (
                    <PersonaLine key={line.persona} persona={line.persona} text={line.text} showRole />
                  ))}
                </section>
              ))}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
    </div>
  )
}
