import { Bot, GitPullRequest, Layers } from "lucide-react"

import { Reveal } from "@/components/landing/reveal"
import { copy } from "@/lib/copy"

const ICONS = [Layers, GitPullRequest, Bot] as const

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
        <ul className="grid gap-4 lg:grid-cols-3">
          {copy.pillars.items.map((item, index) => {
            const Icon = ICONS[index]
            return (
              <li
                key={item.title}
                className="flex flex-col gap-3 rounded-md border border-border bg-surface p-6"
              >
                <Icon
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="size-5 text-primary"
                />
                <h3 className="text-h3 text-ink">{item.title}</h3>
                <p className="text-body text-ink-muted">{item.text}</p>
              </li>
            )
          })}
        </ul>
      </Reveal>
    </section>
  )
}
