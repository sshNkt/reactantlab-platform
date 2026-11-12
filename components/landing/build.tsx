import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

export function Build() {
  const { build } = copy
  return (
    <section
      id="what-youll-build"
      aria-labelledby="build-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <div className="flex max-w-prose flex-col gap-4">
          <h2 id="build-title" className="text-h1 text-ink">
            {build.title}
          </h2>
          <p className="text-body text-ink-muted">{build.text}</p>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2">
          {build.sprints.map((sprint) => (
            <li
              key={sprint.title}
              className="flex flex-col gap-4 rounded-md border border-border bg-surface p-6"
            >
              <h3 className="text-h3 text-ink">{sprint.title}</h3>
              <ul className="flex flex-col gap-3 text-body text-ink-muted">
                {sprint.items.map((item) => (
                  <li
                    key={item}
                    className="border-t border-border pt-3 first:border-t-0 first:pt-0"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <ul className="flex flex-wrap gap-2">
          {build.stack.map((tech) => (
            <li
              key={tech}
              className="rounded-sm border border-border px-2 py-1 text-mono-sm text-ink-muted"
            >
              {tech}
            </li>
          ))}
        </ul>
        {/* Placeholder for the reference Slotly screenshot: browser frame, empty surface */}
        <div
          aria-hidden="true"
          className="overflow-hidden rounded-lg border border-border bg-bg"
        >
          <div className="flex items-center gap-4 border-b border-border bg-surface px-4 py-2">
            <div className="flex gap-1">
              <span className="size-2 rounded-full bg-border-control" />
              <span className="size-2 rounded-full bg-border-control" />
              <span className="size-2 rounded-full bg-border-control" />
            </div>
            <div className="h-6 flex-1 rounded-sm border border-border bg-surface-raised" />
          </div>
          <div className="aspect-video bg-surface" />
        </div>
      </Reveal>
    </section>
  )
}
