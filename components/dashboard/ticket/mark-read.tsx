"use client"

import { useEffect } from "react"
import { markTicketReadAction } from "@/app/app/actions"

/**
 * Renders nothing. Records the Read step once the ticket page is on screen: a Server Action called from an effect, because it
 * is a user event. (The render itself does write too: reconcile and ensureTicketRuns run while a screen is rendered, by agreement;
 * they repair state from GitHub, while Read is the user's own action.)
 */
export function MarkRead({ code }: { code: string }) {
  useEffect(() => {
    void markTicketReadAction(code)
  }, [code])
  return null
}
