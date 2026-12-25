"use client"

import { motion, useReducedMotion } from "motion/react"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import type { StandupLine } from "@/lib/dashboard/types"

const STAGGER_S = 0.7
const FADE_S = 0.25
const RISE_PX = 8

/** The three replies appear one after another; with reduced motion they are there at once. */
export function StandupThread({ lines }: { lines: ReadonlyArray<StandupLine> }) {
  const reduced = useReducedMotion()
  return (
    <ul className="flex flex-col gap-4">
      {lines.map((line, index) => (
        <motion.li
          key={line.persona}
          initial={reduced ? false : { opacity: 0, y: RISE_PX }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? { duration: 0 } : { delay: index * STAGGER_S, duration: FADE_S, ease: "easeOut" }}
        >
          <PersonaLine persona={line.persona} text={line.text} showRole />
        </motion.li>
      ))}
    </ul>
  )
}
