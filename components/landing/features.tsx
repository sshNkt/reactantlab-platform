import { PlainGrid } from "@/components/landing/features-plain"
import { Reveal } from "@/components/landing/Reveal"
import { FeaturesGrid } from "@/components/landing/features-grid"
import { copy } from "@/lib/copy"

export function Features() {
  const { features } = copy
  return (
    <section
      id="features"
      aria-labelledby="features-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="features-title" className="max-w-prose text-h1 text-ink">
          {features.title}
        </h2>
        <FeaturesGrid>
          <PlainGrid />
        </FeaturesGrid>
      </Reveal>
    </section>
  )
}
