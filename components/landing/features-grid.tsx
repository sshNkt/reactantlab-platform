"use client"

import dynamic from "next/dynamic"
import { useEffect, useState, useSyncExternalStore } from "react"
import {
  Coffee,
  FileText,
  Flag,
  GitPullRequest,
  ListChecks,
  MessageSquareCode,
  MessagesSquare,
  Users,
  type LucideIcon,
} from "lucide-react"

import { copy } from "@/lib/copy"

type FeatureIcon = (typeof copy.features.items)[number]["icon"]

const ICONS: Record<FeatureIcon, LucideIcon> = {
  users: Users,
  coffee: Coffee,
  "file-text": FileText,
  "git-pull-request": GitPullRequest,
  "list-checks": ListChecks,
  "message-square-code": MessageSquareCode,
  "messages-square": MessagesSquare,
  flag: Flag,
}

// Effects only on desktop with a fine pointer and no reduced-motion preference.
const EFFECTS_QUERIES = [
  "(min-width: 1024px)",
  "(pointer: fine)",
  "(prefers-reduced-motion: no-preference)",
]

function subscribeEffects(onChange: () => void) {
  const lists = EFFECTS_QUERIES.map((q) => window.matchMedia(q))
  lists.forEach((l) => l.addEventListener("change", onChange))
  return () => lists.forEach((l) => l.removeEventListener("change", onChange))
}

function getEffects() {
  return EFFECTS_QUERIES.every((q) => window.matchMedia(q).matches)
}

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

function FeatureIconMark({ name }: { name: FeatureIcon }) {
  const Icon = ICONS[name]
  return (
    <Icon aria-hidden="true" strokeWidth={1.5} className="size-5 text-primary" />
  )
}

function PlainGrid() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {copy.features.items.map((item) => (
        <li
          key={item.title}
          className="flex flex-col gap-3 rounded-md border border-border bg-surface p-6"
        >
          <FeatureIconMark name={item.icon} />
          <h3 className="text-h3 text-ink">{item.title}</h3>
          <p className="text-body text-ink-muted">{item.text}</p>
        </li>
      ))}
    </ul>
  )
}

// Effects engine is loaded only when the effects are actually on.
const MagicBento = dynamic(() => import("@/components/MagicBento"), {
  loading: () => <PlainGrid />,
})

const BENTO_ITEMS = copy.features.items.map((item) => ({
  id: item.title,
  title: item.title,
  description: item.text,
  icon: <FeatureIconMark name={item.icon} />,
}))

export function FeaturesGrid() {
  const effects = useSyncExternalStore(subscribeEffects, getEffects, () => false)
  const accent = useAccent()

  if (!effects || !accent) return <PlainGrid />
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
