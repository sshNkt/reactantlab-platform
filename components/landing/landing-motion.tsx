"use client"

import { MotionConfig } from "motion/react"

/** Honour prefers-reduced-motion for every motion component below. */
export function LandingMotion({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>
}
