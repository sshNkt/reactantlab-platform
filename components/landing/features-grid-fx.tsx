"use client"

import { useEffect, useState } from "react"

import { FeatureIconMark } from "@/components/landing/features-icons"
import { PlainGrid } from "@/components/landing/features-plain"
import MagicBento from "@/components/MagicBento"
import { copy } from "@/lib/copy"

/** Accent token as a color string, read at runtime and refreshed on theme change. */
function useAccent() {
  const [accent, setAccent] = useState<string | undefined>()
  useEffect(() => {
    const read = () =>
      setAccent(
        getComputedStyle(document.documentElement)
          .getPropertyValue("--ds-accent")
          .trim() || undefined,
      )
    const scheme = window.matchMedia("(prefers-color-scheme: light)")
    read()
    scheme.addEventListener("change", read)
    return () => scheme.removeEventListener("change", read)
  }, [])
  return accent
}

const BENTO_ITEMS = copy.features.items.map((item) => ({
  id: item.title,
  title: item.title,
  description: item.text,
  icon: <FeatureIconMark name={item.icon} />,
}))

/** Lazy chunk: only loaded on desktop, near the screen, without reduced motion. */
export default function FeaturesGridFx() {
  const accent = useAccent()
  if (!accent) return <PlainGrid />
  return (
    <MagicBento
      items={BENTO_ITEMS}
      columns={4}
      rowHeight={256}
      gap={16}
      radius={12}
      glowColor={accent}
      textAutoHide={false}
      enableBorderGlow
      enableSpotlight
      spotlightRadius={300}
      enableStars={false}
      enableTilt={false}
      enableMagnetism={false}
      clickEffect={false}
      intro={false}
    />
  )
}
