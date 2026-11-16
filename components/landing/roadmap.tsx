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
      <Reveal className="page-container flex flex-col gap-8">
        <h2 id="roadmap-title" className="max-w-prose text-h1 text-ink">
          {roadmap.title}
        </h2>
        <ol className="flex flex-col lg:grid lg:grid-cols-5">
          {roadmap.items.map((item, i) => {
            const isFirst = i === 0
            const isLast = i === roadmap.items.length - 1
            return (
              <li
                key={item.title}
                className="relative flex flex-col items-start gap-2 pb-8 pl-8 last:pb-0 lg:pt-8 lg:pr-6 lg:pb-0 lg:pl-0"
              >
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className="absolute top-2 left-2 h-full w-px bg-border lg:left-0 lg:h-px lg:w-full"
                  />
                )}
                <span
                  aria-hidden="true"
                  className={
                    isFirst
                      ? "absolute top-0 left-0 size-4 rounded-full bg-primary"
                      : "absolute top-0 left-0 size-4 rounded-full bg-ink-muted"
                  }
                />
                <span className="rounded-sm border border-border px-2 py-1 text-caption text-ink-muted">
                  {item.badge}
                </span>
                <h3 className="text-h3 text-ink">{item.title}</h3>
                <p className="text-body text-ink-muted">{item.text}</p>
              </li>
            )
          })}
        </ol>
        <p className="max-w-prose text-body text-ink-muted">{roadmap.note}</p>
      </Reveal>
    </section>
  )
}
