"use client"

import { useEffect } from "react"
import { markTicketReadAction } from "@/app/app/actions"

/** Renders nothing. Records the Read step once the ticket page is on screen (a Server Action from an effect, not from the render). */
export function MarkRead({ code }: { code: string }) {
  useEffect(() => {
    void markTicketReadAction(code)
  }, [code])
  return null
}
