"use client"

import dynamic from "next/dynamic"
import { useEffect, useRef, useState } from "react"

// Client-only, loaded after the main content (see effect below).
const FaultyTerminal = dynamic(() => import("@/components/FaultyTerminal"), {
  ssr: false,
})

/** Tweak the look here. tint, lightMode, mouseReact and pause are set at runtime. */
const TERMINAL_PROPS = {
  glyphs: "blocks",
  scale: 1.5,
  digitSize: 1.2,
  timeScale: 0.3,
  brightness: 0.6,
  glow: 0.3,
  persistence: 0.5,
  curvature: 0.1,
  vignette: 0.15,
  scramble: 0.3,
  scanlineIntensity: 0.3,
  glitchAmount: 0.3,
  flickerAmount: 0.2,
  noiseAmp: 1,
  chromaticAberration: 0,
  clickEffect: "none",
  pageLoadAnimation: false,
} as const

const ACCENT_VAR = "--ds-accent"
const FINE_POINTER = "(pointer: fine)"
const REDUCED = "(prefers-reduced-motion: reduce)"
const LIGHT = "(prefers-color-scheme: light)"

type Runtime = {
  tint: string
  isLight: boolean
  reduced: boolean
  mouse: boolean
}

function readRuntime(): Runtime | null {
  // tint = accent token of the current theme, read from CSS at runtime.
  const tint = getComputedStyle(document.documentElement)
    .getPropertyValue(ACCENT_VAR)
    .trim()
  if (!tint.startsWith("#")) return null // renderer takes hex only
  const mq = (query: string) => window.matchMedia(query).matches
  return {
    tint,
    isLight: mq(LIGHT),
    reduced: mq(REDUCED),
    mouse: mq(FINE_POINTER),
  }
}

/** One-shot check; the probe canvas is released right away. */
function supportsWebgl2(): boolean {
  const gl = document.createElement("canvas").getContext("webgl2")
  if (!gl || gl.isContextLost()) return false
  gl.getExtension("WEBGL_lose_context")?.loseContext()
  return true
}

/** Faulty Terminal behind the Hero (absolute, fills the Hero section). */
export function HeroBackground() {
  const rootRef = useRef<HTMLDivElement>(null)
  const [runtime, setRuntime] = useState<Runtime | null>(null)
  const [visible, setVisible] = useState(true)
  // Once failed, FaultyTerminal is never mounted again (no remount loop).
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const update = () => {
      if (!supportsWebgl2()) {
        setFailed(true)
        return
      }
      setRuntime(readRuntime())
    }
    const handle =
      window.requestIdleCallback?.(update) ?? window.setTimeout(update, 200)
    const queries = [LIGHT, REDUCED, FINE_POINTER].map((q) =>
      window.matchMedia(q)
    )
    queries.forEach((q) => q.addEventListener("change", update))
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(handle)
      else window.clearTimeout(handle)
      queries.forEach((q) => q.removeEventListener("change", update))
    }
  }, [])

  // Pause while the Hero is off-screen (this layer fills the Hero section).
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting)
    )
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  // webglcontextlost does not bubble, so listen in the capture phase.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onLost = () => setFailed(true)
    root.addEventListener("webglcontextlost", onLost, { capture: true })
    return () =>
      root.removeEventListener("webglcontextlost", onLost, { capture: true })
  }, [])

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-20 bg-bg"
    >
      {runtime && !failed ? (
        <FaultyTerminal
          {...TERMINAL_PROPS}
          tint={runtime.tint}
          lightMode={runtime.isLight}
          mouseReact={runtime.mouse}
          pause={runtime.reduced || !visible}
        />
      ) : null}
    </div>
  )
}
