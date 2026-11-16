import Check from "lucide-react/icons/check"
import X from "lucide-react/icons/x"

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
      <Reveal className="page-container flex flex-col gap-8">
        <h2 id="audience-title" className="max-w-prose text-h1 text-ink">
          {audience.title}
        </h2>
        <ul className="grid gap-6 lg:grid-cols-3 lg:gap-8">
          {audience.items.map((item) => (
            <li key={item.title} className="flex items-start gap-3">
              <Check
                aria-hidden="true"
                strokeWidth={1.5}
                className="size-6 shrink-0 text-success"
              />
              <div className="flex max-w-prose flex-col gap-2">
                <h3 className="text-h3 text-ink">{item.title}</h3>
                <p className="text-body text-ink-muted">{item.text}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="flex max-w-prose items-start gap-3 border-t border-border pt-6 text-body text-ink-muted">
          <X aria-hidden="true" strokeWidth={1.5} className="size-6 shrink-0" />
          {audience.notFor}
        </p>
      </Reveal>
    </section>
  )
}
