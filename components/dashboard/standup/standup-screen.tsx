import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import { formatLongDate } from "@/lib/dashboard/format-date"
import type { MockStandup } from "@/lib/mock"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import { StandupThread } from "./standup-thread"

const { standup } = dashboardCopy

const headline = (item: MockStandup) => `${standup.title} · ${standup.day} ${item.day} · ${standup.sprint} ${item.sprint}`

export function StandupScreen({ today, earlier }: { today: MockStandup; earlier: ReadonlyArray<MockStandup> }) {
  return (
    <div className="flex max-w-prose flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.standup}</PageTitle>
      <header className="flex flex-col gap-1">
        <h2 className="text-h3 text-ink">{headline(today)}</h2>
        <time dateTime={today.date} className="text-body-sm text-ink-muted">
          {formatLongDate(today.date)}
        </time>
      </header>
      <StandupThread lines={today.lines} />
      <div>
        <LinkButton href="/app/ticket">{standup.openTicket}</LinkButton>
      </div>
      {earlier.length > 0 ? (
        <Accordion>
          <AccordionItem value="earlier">
            <AccordionTrigger>{standup.earlier}</AccordionTrigger>
            <AccordionContent className="flex flex-col gap-6">
              {earlier.map((item) => (
                <section key={item.date} className="flex flex-col gap-3">
                  <h3 className="text-body-sm text-ink-muted">
                    {headline(item)} · {formatLongDate(item.date)}
                  </h3>
                  {item.lines.map((line) => (
                    <PersonaLine key={line.persona} persona={line.persona} text={line.text} />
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
