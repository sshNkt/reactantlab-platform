"use client"

import dynamic from "next/dynamic"
import { useSyncExternalStore } from "react"

import { PlainPillarList } from "@/components/landing/pillar-content"

// Effects only with a fine pointer and no reduced-motion preference.
const EFFECTS_QUERIES = ["(pointer: fine)", "(prefers-reduced-motion: no-preference)"]

function subscribeEffects(onChange: () => void) {
  const lists = EFFECTS_QUERIES.map((q) => window.matchMedia(q))
  lists.forEach((l) => l.addEventListener("change", onChange))
  return () => lists.forEach((l) => l.removeEventListener("change", onChange))
}

function getEffects() {
  return EFFECTS_QUERIES.every((q) => window.matchMedia(q).matches)
}

// PixelCard (canvas) is loaded only when the effects are on.
const PillarCardsFx = dynamic(() => import("@/components/landing/pillar-cards-fx"), {
  loading: () => <PlainPillarList />,
})

export function PillarCards() {
  const effects = useSyncExternalStore(subscribeEffects, getEffects, () => false)
  return effects ? <PillarCardsFx /> : <PlainPillarList />
}
