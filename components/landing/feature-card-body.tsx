import { FeatureIconMark } from "@/components/landing/features-icons"
import { FeatureIllustration } from "@/components/landing/features-illustrations"
import type { copy } from "@/lib/copy"

type Item = (typeof copy.features.items)[number]

/** Card content shared by the plain grid and MagicBento: same markup, no jump. */
export function FeatureCardBody({ item }: { item: Item }) {
  return (
    <>
      <FeatureIllustration name={item.icon} />
      <h3 className="flex items-start gap-2 text-h3 text-ink">
        <span className="shrink-0">
          <FeatureIconMark name={item.icon} />
        </span>
        {item.title}
      </h3>
      <p className="text-body text-ink-muted">{item.text}</p>
    </>
  )
}
