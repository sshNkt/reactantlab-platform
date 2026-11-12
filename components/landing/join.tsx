import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

/**
 * Final call. The form is not built yet: the empty frame reserves its height
 * (email + button, two optional questions) so nothing shifts when it lands.
 * Mobile: stacked fields, min-h-72 (288px). lg: two questions side by side, min-h-48 (192px).
 */
export function Join() {
  const { join } = copy
  return (
    <section
      id="join"
      aria-labelledby="join-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <div className="flex max-w-prose flex-col gap-4">
          <h2 id="join-title" className="text-h1 text-ink">
            {join.title}
          </h2>
          <p className="text-body text-ink-muted">{join.text}</p>
        </div>
        <div
          aria-hidden="true"
          className="min-h-72 max-w-prose rounded-md border border-border lg:min-h-48"
        />
      </Reveal>
    </section>
  )
}
