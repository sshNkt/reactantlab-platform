"use client"

import { useSyncExternalStore } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { dashboardCopy } from "@/lib/copy"

const { project } = dashboardCopy
const TABS = project.tabs

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange)
  return () => window.removeEventListener("hashchange", onChange)
}
const readHash = () => window.location.hash.slice(1)
const readServerHash = () => ""

/** Five doc tabs; the URL anchor (#api, ...) selects a tab and follows the selection. */
export function ProjectTabs() {
  const hash = useSyncExternalStore(subscribe, readHash, readServerHash)
  const value = TABS.some((tab) => tab.value === hash) ? hash : TABS[0].value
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
        <TabsContent key={tab.value} value={tab.value}>
          <p className="rounded-md border border-border bg-surface p-4 text-body-sm text-ink-muted">
            {project.stubPrefix} <code className="font-mono text-mono-sm text-ink">docs/{tab.value}.md</code>{" "}
            {project.stubSuffix}
          </p>
        </TabsContent>
      ))}
    </Tabs>
  )
}
