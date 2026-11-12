import { Reveal } from "@/components/landing/Reveal"
import { StepsTimeline } from "@/components/landing/steps-timeline"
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
        <StepsTimeline />
        <p className="max-w-prose text-body text-ink-muted">{how.footer}</p>
      </Reveal>
    </section>
  )
}
