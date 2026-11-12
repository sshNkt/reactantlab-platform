import { PillarCards } from "@/components/landing/pillar-cards"
import { PlainPillarList } from "@/components/landing/pillar-content"
import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

export function Pillars() {
  return (
    <section
      aria-labelledby="pillars-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto max-w-page px-4 sm:px-8">
        <h2 id="pillars-title" className="sr-only">
          {copy.pillars.srTitle}
        </h2>
        <PillarCards>
          <PlainPillarList />
        </PillarCards>
      </Reveal>
    </section>
  )
}
