"use client"

import { LazyMotion, MotionConfig } from "motion/react"

// Animation features are fetched as a separate chunk after hydration.
const loadFeatures = () =>
  import("@/components/landing/motion-features").then((mod) => mod.default)

/** Honour prefers-reduced-motion for every motion component below. */
export function LandingMotion({ children }: { children: React.ReactNode }) {
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  )
}
