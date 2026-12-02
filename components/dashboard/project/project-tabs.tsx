"use client"

import { useEffect, useSyncExternalStore, type ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { dashboardCopy } from "@/lib/copy"
import { parseDocsHash, sectionId } from "@/lib/docs/hash"

const TABS = dashboardCopy.project.tabs

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange)
  return () => window.removeEventListener("hashchange", onChange)
}
const readHash = () => window.location.hash.slice(1)
const readServerHash = () => ""

/**
 * The five docs as tabs. `docs` are rendered on the server (tab value -> content) and arrive as slots.
 * The URL hash selects the tab (`#api`) and, with a section, scrolls to its heading (`#api/post-apibookings`).
 */
export function ProjectTabs({ docs }: { docs: Readonly<Record<string, ReactNode>> }) {
  const hash = useSyncExternalStore(subscribe, readHash, readServerHash)
  const target = parseDocsHash(hash)
  const value = target?.tab ?? TABS[0].value
  const slug = target?.slug ?? null

  useEffect(() => {
    if (!slug) return
    const scroll = () => {
      const el = document.getElementById(sectionId(value, slug))
      if (!el) return false
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })
      return true
    }
    // The panel mounts with the tab; if it is not there yet, try once more on the next frame.
    if (scroll()) return
    const frame = requestAnimationFrame(scroll)
    return () => cancelAnimationFrame(frame)
  }, [value, slug])

  return (
    <Tabs value={value} onValueChange={(next) => { window.location.hash = String(next) }}>
      <TabsList className="max-w-full overflow-x-auto">
        {TABS.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {TABS.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} className="max-w-ticket">
          {docs[tab.value]}
        </TabsContent>
      ))}
    </Tabs>
  )
}
