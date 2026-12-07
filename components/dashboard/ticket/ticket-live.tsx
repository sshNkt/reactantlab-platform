"use client"

import { useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState, useTransition } from "react"
import { dashboardCopy } from "@/lib/copy"
import { reconcileTicketNow } from "@/app/app/actions"
import { nextReconcileAnchor, POLL_INTERVAL_MS, pollDecision, pollModeOf, reconcileDueIn, shouldCheckNow, shouldRefresh, type PollMode } from "@/lib/dashboard/poll-plan"
import { parseTicketStatus, type TicketStatus } from "@/lib/dashboard/ticket-status"

type Props = {
  code: string
  /** Computed on the server with the same functions as the endpoint: no request on load. */
  initialWaiting: boolean
  /** RL-55: the Merge step is current (see `isAwaitingMerge`). */
  initialAwaitingMerge: boolean
  initialFingerprint: string
}

/** One read-only request; any failure (network, status, shape) is a skipped tick, silently. */
async function fetchStatus(code: string, signal?: AbortSignal): Promise<TicketStatus | null> {
  try {
    const res = await fetch(`/api/ticket-status?ticket=${encodeURIComponent(code)}`, { cache: "no-store", credentials: "same-origin", signal })
    if (!res.ok) return null
    return parseTicketStatus(await res.json())
  } catch {
    return null
  }
}

/**
 * RL-31: keeps the ticket page current. While a result is awaited (or, RL-55, a merge: polling only, no reconcile with GitHub) it asks `/api/ticket-status` every POLL_INTERVAL_MS; when the
 * fingerprint changes it calls `router.refresh()` (server components re-render, client state such as the Kai chat is kept).
 * No polling in a background tab; on return to the tab or on window focus one check runs at once. Renders only a visually hidden live region.
 * Page Visibility API: https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API
 * window focus event: https://developer.mozilla.org/en-US/docs/Web/API/Window/focus_event
 * router.refresh: https://nextjs.org/docs/app/api-reference/functions/use-router#routerrefresh
 */
export function TicketLive({ code, initialWaiting, initialAwaitingMerge, initialFingerprint }: Props) {
  const router = useRouter()
  const initialMode = pollModeOf({ waiting: initialWaiting, awaitingMerge: initialAwaitingMerge })
  const [mode, setMode] = useState<PollMode>(initialMode)
  // Changes when the page is reloaded with a new server answer (adjusting state while rendering, not in an effect).
  const [seenInitial, setSeenInitial] = useState<PollMode>(initialMode)
  if (seenInitial !== initialMode) {
    setSeenInitial(initialMode)
    setMode(initialMode)
  }
  // Restarts the loop (and its 15-minute count) after a return to the tab.
  const [epoch, setEpoch] = useState(0)
  const [announcement, setAnnouncement] = useState(0)
  const [refreshing, startRefresh] = useTransition()
  const [announcePending, setAnnouncePending] = useState(false)
  const lastFingerprint = useRef(initialFingerprint)
  const inFlight = useRef(false)
  const lastCheckAt = useRef<number | null>(null)
  // Start of the wait or of the last reconcile call; survives loop restarts (epoch), cleared when nothing is awaited.
  const reconcileAnchor = useRef<number | null>(null)

  // Announce once the refreshed page has arrived (the transition ended), never on a tick without a change (adjusting state while rendering).
  const [wasRefreshing, setWasRefreshing] = useState(false)
  if (refreshing !== wasRefreshing) {
    setWasRefreshing(refreshing)
    if (!refreshing && announcePending) {
      setAnnouncePending(false)
      setAnnouncement((n) => n + 1)
    }
  }

  const apply = useCallback(
    (status: TicketStatus) => {
      if (shouldRefresh(lastFingerprint.current, status.fingerprint)) {
        lastFingerprint.current = status.fingerprint
        setAnnouncePending(true)
        startRefresh(() => router.refresh())
      }
      setMode(pollModeOf(status))
    },
    [router],
  )

  // The polling loop: one request at a time, the next tick is scheduled only after the previous answer.
  useEffect(() => {
    reconcileAnchor.current = nextReconcileAnchor(reconcileAnchor.current, Date.now(), mode === "result")
    if (mode === "none") return
    const startedAt = Date.now()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const decision = pollDecision({ visible: document.visibilityState === "visible", waiting: true, elapsedMs: Date.now() - startedAt })
      if (decision === "poll") timer = setTimeout(tick, POLL_INTERVAL_MS)
    }
    const tick = async () => {
      // Hidden: stop here, the return to the tab restarts the loop. A check after focus in flight: try again later, do not drop the loop.
      if (document.visibilityState !== "visible") return
      if (inFlight.current) return schedule()
      inFlight.current = true
      const now = Date.now()
      if (reconcileDueIn(mode, { visible: true, elapsedMs: now - startedAt, sinceLastMs: now - (reconcileAnchor.current ?? now) })) {
        reconcileAnchor.current = now
        // Failure is not an error for the user: the status check below runs anyway.
        await reconcileTicketNow().catch(() => null)
        if (controller.signal.aborted) {
          inFlight.current = false
          return
        }
      }
      const status = await fetchStatus(code, controller.signal)
      inFlight.current = false
      if (controller.signal.aborted) return
      if (status) {
        apply(status)
        if (pollModeOf(status) === "none") return
      }
      schedule()
    }
    schedule()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [mode, epoch, code, apply])

  // Back on the tab or the window got focus (the terminal is next to the browser, the tab is never hidden): one check at once, so a push
  // made while nothing was awaited is noticed; if a result is awaited, polling starts anew. focus + visibilitychange in a row make one check.
  useEffect(() => {
    const controller = new AbortController()
    const check = async () => {
      if (document.visibilityState !== "visible") return
      if (!shouldCheckNow({ inFlight: inFlight.current, lastCheckAt: lastCheckAt.current, now: Date.now() })) return
      lastCheckAt.current = Date.now()
      inFlight.current = true
      const status = await fetchStatus(code, controller.signal)
      inFlight.current = false
      if (controller.signal.aborted || !status) return
      apply(status)
      if (pollModeOf(status) !== "none") setEpoch((n) => n + 1)
    }
    document.addEventListener("visibilitychange", check)
    window.addEventListener("focus", check)
    return () => {
      controller.abort()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("focus", check)
    }
  }, [code, apply])

  return (
    <div aria-live="polite" className="sr-only">
      {announcement > 0 ? <span key={announcement}>{dashboardCopy.ticket.resultsUpdated}</span> : null}
    </div>
  )
}
