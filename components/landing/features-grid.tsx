"use client"

import { lazy, Suspense, type ReactNode } from "react"

import { useEffectsGate } from "@/components/landing/use-effects-gate"

// Effects only on desktop with a fine pointer and no reduced-motion preference.
// Extra width condition (unlike Pillars): the bento grid only makes sense from lg up.
const EFFECTS_QUERIES = [
  "(min-width: 1024px)",
  "(pointer: fine)",
  "(prefers-reduced-motion: no-preference)",
]

// MagicBento is fetched only when the gate opens (near screen + queries match).
const FeaturesGridFx = lazy(() => import("@/components/landing/features-grid-fx"))

/** `children` is the server-rendered plain grid: SSR output and fallback. */
export function FeaturesGrid({ children }: { children: ReactNode }) {
  const [ref, active] = useEffectsGate<HTMLDivElement>(EFFECTS_QUERIES)
  return (
    <div ref={ref}>
      <Suspense fallback={children}>{active ? <FeaturesGridFx /> : children}</Suspense>
    </div>
  )
}
