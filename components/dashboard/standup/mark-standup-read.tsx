"use client"

import { useEffect } from "react"
import { markStandupReadAction } from "@/app/app/standup/actions"

/** Renders nothing. Opening the Standup screen is a user event: the server action sets `read_at` once (a repeat changes nothing). */
export function MarkStandupRead() {
  useEffect(() => {
    void markStandupReadAction()
  }, [])
  return null
}
