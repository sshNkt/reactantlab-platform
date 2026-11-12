"use client"

import { useReducedMotion } from "motion/react"
import * as m from "motion/react-m"

/** Appears once on scroll: opacity + 8px shift, 250 ms, ease-out. */
export function Reveal({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const reduced = useReducedMotion()
  return (
    <m.div
      data-reveal=""
      className={className}
      initial={reduced ? false : { opacity: 0, y: 8 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      transition={{ duration: 0.25, ease: "easeOut" }}
    >
      {children}
    </m.div>
  )
}
