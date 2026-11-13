import { Reveal } from "@/components/landing/Reveal"
import {
  PullRequestFragment,
  ReviewFragment,
  StandupFragment,
  TicketFragment,
} from "@/components/landing/step-fragments"
import { StepsSwitcher } from "@/components/landing/steps-switcher"
import { copy } from "@/lib/copy"

export function HowItWorks() {
  const { how } = copy
  return (
    <section
      id="how-it-works"
      aria-labelledby="how-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="how-title" className="max-w-prose text-h1 text-ink">
          {how.title}
        </h2>
        <StepsSwitcher
          label={how.stepsLabel}
          steps={how.steps}
          panels={[
            <StandupFragment key="standup" />,
            <TicketFragment key="ticket" />,
            <PullRequestFragment key="pr" />,
            <ReviewFragment key="review" />,
          ]}
        />
        <p className="max-w-prose text-body text-ink-muted">{how.footer}</p>
      </Reveal>
    </section>
  )
}
