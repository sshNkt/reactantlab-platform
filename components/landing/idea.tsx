import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"

export function Idea() {
  const { idea } = copy
  return (
    <section
      aria-labelledby="idea-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="idea-title" className="max-w-prose text-h1 text-ink">
          {idea.title}
        </h2>
        <div className="grid gap-8 sm:grid-cols-2">
          <Column title={idea.left.title} items={idea.left.items} muted />
          <Column title={idea.right.title} items={idea.right.items} />
        </div>
        <p className="max-w-prose text-body text-ink">{idea.closing}</p>
      </Reveal>
    </section>
  )
}

function Column({
  title,
  items,
  muted = false,
}: {
  title: string
  items: readonly string[]
  muted?: boolean
}) {
  const tone = muted ? "text-ink-muted" : "text-ink"
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-6">
      <h3 className={`text-h3 ${tone}`}>{title}</h3>
      <ul className={`flex flex-col gap-3 text-body ${tone}`}>
        {items.map((item) => (
          <li key={item} className="border-t border-border pt-3 first:border-t-0 first:pt-0">
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}
