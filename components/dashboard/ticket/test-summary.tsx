"use client"

import { useSyncExternalStore } from "react"
import { dashboardCopy } from "@/lib/copy"
import { formatClock } from "@/lib/dashboard/criteria-view"

const subscribe = () => () => {}

/**
 * "N of M passed · run HH:MM · attempt N". The server cannot know the user's time zone: it renders UTC,
 * and the browser re-renders in the local zone right after hydration (useSyncExternalStore, no mismatch warning).
 */
export function TestSummary({ passed, total, completedAt, attempt }: { passed: number; total: number; completedAt: string; attempt: number }) {
  const time = useSyncExternalStore(
    subscribe,
    () => formatClock(completedAt),
    () => formatClock(completedAt, "UTC"),
  )
  return <p className="font-mono text-mono-sm text-ink-muted">{dashboardCopy.ticket.testSummary(passed, total, time, attempt)}</p>
}
