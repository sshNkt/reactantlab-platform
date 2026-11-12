import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

export function Roadmap() {
  const { roadmap } = copy
  return (
    <section
      id="roadmap"
      aria-labelledby="roadmap-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="roadmap-title" className="max-w-prose text-h1 text-ink">
          {roadmap.title}
        </h2>
        <ol className="flex max-w-prose flex-col">
          {roadmap.items.map((item) => (
            <li
              key={item.title}
              className="flex flex-col gap-2 border-b border-border py-4 first:pt-0"
            >
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-h3 text-ink">{item.title}</h3>
                <span className="rounded-sm border border-border px-2 py-0.5 text-caption text-ink-muted">
                  {item.badge}
                </span>
              </div>
              <p className="text-body text-ink-muted">{item.text}</p>
            </li>
          ))}
        </ol>
        <p className="max-w-prose text-body text-ink-muted">{roadmap.note}</p>
      </Reveal>
    </section>
  )
}
