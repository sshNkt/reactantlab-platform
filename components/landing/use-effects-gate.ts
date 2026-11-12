"use client"

import { useEffect, useRef, useState } from "react"

// Start loading effect code a bit before the block scrolls into view.
const NEAR_SCREEN_MARGIN = "600px"

/**
 * True once the block is near the viewport AND every media query matches
 * (fine pointer, no reduced-motion preference, ...). Stays true afterwards.
 * Until then no effect code is requested, so mobile never downloads it.
 */
export function useEffectsGate<T extends HTMLElement>(queries: readonly string[]) {
  const ref = useRef<T>(null)
  const [active, setActive] = useState(false)

  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === "undefined") return
    const lists = queries.map((q) => window.matchMedia(q))
    let near = false
    const update = () => {
      if (near && lists.every((l) => l.matches)) setActive(true)
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        near = entry.isIntersecting
        update()
      },
      { rootMargin: NEAR_SCREEN_MARGIN },
    )
    observer.observe(node)
    lists.forEach((l) => l.addEventListener("change", update))
    return () => {
      observer.disconnect()
      lists.forEach((l) => l.removeEventListener("change", update))
    }
  }, [queries])

  return [ref, active] as const
}
