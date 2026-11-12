"use client"

import { useSyncExternalStore, type CSSProperties } from "react"

import PixelCard from "@/components/PixelCard"
import {
  PILLAR_CARD_CLASS,
  PILLAR_LIST_CLASS,
  PillarContent,
  PlainPillarList,
} from "@/components/landing/pillar-content"
import { copy } from "@/lib/copy"

// Background effect: restrained on purpose.
const PIXEL_SPEED = 20
const PIXEL_OPACITY = 0.3
const PIXEL_GLOW = 0.4

// Corner radius from the radius-md token (PixelCard reads --pixel-card-radius).
const RADIUS_STYLE = { "--pixel-card-radius": "var(--ds-radius-md)" } as CSSProperties

const SCHEME_QUERY = "(prefers-color-scheme: light)"
const SEP = "|"

function subscribeScheme(onChange: () => void) {
  const list = window.matchMedia(SCHEME_QUERY)
  list.addEventListener("change", onChange)
  return () => list.removeEventListener("change", onChange)
}

/** Token values (accent shades) and theme, read at runtime: "theme|accent|hover|subtle". */
function getTokens() {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string) => style.getPropertyValue(name).trim()
  const theme = window.matchMedia(SCHEME_QUERY).matches ? "light" : "dark"
  return [
    theme,
    read("--ds-accent"),
    read("--ds-accent-hover"),
    read("--ds-accent-subtle"),
  ].join(SEP)
}

export default function PillarCardsFx() {
  const tokens = useSyncExternalStore(subscribeScheme, getTokens, () => "")
  const [theme, accent, hover, subtle] = tokens.split(SEP)
  if (!accent) return <PlainPillarList />

  return (
    <ul className={PILLAR_LIST_CLASS}>
      {copy.pillars.items.map((item, index) => (
        <li key={item.title} className="flex">
          <PixelCard
            colors={[accent, hover, subtle]}
            glowColor={accent}
            theme={theme === "light" ? "light" : "dark"}
            trigger="hover"
            clickPulse={false}
            intro={false}
            noFocus
            speed={PIXEL_SPEED}
            opacity={PIXEL_OPACITY}
            glow={PIXEL_GLOW}
            className={`${PILLAR_CARD_CLASS} w-full! h-full!`}
            style={RADIUS_STYLE}
          >
            <PillarContent item={item} index={index} className="bg-surface/50 [@media(prefers-color-scheme:light)]:bg-surface/70" />
          </PixelCard>
        </li>
      ))}
    </ul>
  )
}
