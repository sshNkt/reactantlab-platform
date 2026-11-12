import { FeatureIconMark } from "@/components/landing/features-icons"
import { copy } from "@/lib/copy"

export function PlainGrid() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {copy.features.items.map((item) => (
        <li
          key={item.title}
          className="flex flex-col gap-3 rounded-md border border-border bg-surface p-6"
        >
          <FeatureIconMark name={item.icon} />
          <h3 className="text-h3 text-ink">{item.title}</h3>
          <p className="text-body text-ink-muted">{item.text}</p>
        </li>
      ))}
    </ul>
  )
}
