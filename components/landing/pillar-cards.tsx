"use client"

import { lazy, Suspense, type ReactNode } from "react"

import { useEffectsGate } from "@/components/landing/use-effects-gate"

// Effects only with a fine pointer and no reduced-motion preference.
// No width condition here (unlike Features): the cards stay in a column on small screens.
const EFFECTS_QUERIES = ["(pointer: fine)", "(prefers-reduced-motion: no-preference)"]

// PixelCard (canvas) is fetched only when the gate opens (near screen + queries match).
const PillarCardsFx = lazy(() => import("@/components/landing/pillar-cards-fx"))

/** `children` is the server-rendered plain list: SSR output and fallback. */
export function PillarCards({ children }: { children: ReactNode }) {
  const [ref, active] = useEffectsGate<HTMLDivElement>(EFFECTS_QUERIES)
  return (
    <div ref={ref}>
      <Suspense fallback={children}>{active ? <PillarCardsFx /> : children}</Suspense>
    </div>
  )
}
