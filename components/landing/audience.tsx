import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

export function Audience() {
  const { audience } = copy
  return (
    <section
      id="audience"
      aria-labelledby="audience-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="audience-title" className="max-w-prose text-h1 text-ink">
          {audience.title}
        </h2>
        <ul className="grid gap-4 lg:grid-cols-3">
          {audience.items.map((item) => (
            <li
              key={item.title}
              className="flex flex-col gap-3 rounded-md border border-border bg-surface p-6"
            >
              <h3 className="text-h3 text-ink">{item.title}</h3>
              <p className="text-body text-ink-muted">{item.text}</p>
            </li>
          ))}
        </ul>
        <p className="max-w-prose text-body text-ink-muted">{audience.notFor}</p>
      </Reveal>
    </section>
  )
}
