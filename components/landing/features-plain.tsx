import { FeatureCardBody } from "@/components/landing/feature-card-body"
import { copy } from "@/lib/copy"

export function PlainGrid() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {copy.features.items.map((item) => (
        <li
          key={item.title}
          className="flex flex-col gap-3 rounded-md border border-border bg-surface p-6"
        >
          <FeatureCardBody item={item} />
        </li>
      ))}
    </ul>
  )
}
