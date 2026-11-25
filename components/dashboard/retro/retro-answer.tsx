"use client"

import { useCallback, useEffect, useRef } from "react"
import { dashboardCopy } from "@/lib/copy"
import { shouldFocusAfterAnswer } from "@/lib/retro/focus"
import type { FeedbackState } from "@/lib/retro/load"
import { FeedbackForm } from "./feedback-form"

/**
 * The form until the answer is stored, then (Send: the thanks line; Skip: nothing) and `children` (Start Sprint 2 / View your work).
 * When the answer was submitted here, focus moves to the block that replaces the form, so it does not fall back to the page.
 * The "submitted here" mark lives in this component (a ref), not in the module: another visit to the page starts clean.
 */
export function RetroAnswer({ sprintRunId, feedback, children }: { sprintRunId: string; feedback: FeedbackState; children: React.ReactNode }) {
  const submittedHere = useRef(false)
  const after = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!shouldFocusAfterAnswer(submittedHere.current, feedback)) return
    submittedHere.current = false
    after.current?.focus()
  }, [feedback])

  // Stable callbacks: the form reacts to a new action state only, a re-render must not reset the mark.
  const onSubmitted = useCallback(() => {
    submittedHere.current = true
  }, [])
  const onFailed = useCallback(() => {
    submittedHere.current = false
  }, [])

  if (feedback === "none") {
    return (
      <FeedbackForm sprintRunId={sprintRunId} onSubmitted={onSubmitted} onFailed={onFailed} />
    )
  }
  return (
    <div ref={after} tabIndex={-1} className="flex flex-col gap-8 outline-offset-4">
      {feedback === "sent" ? (
        <p role="status" className="text-body text-ink">
          {dashboardCopy.retro.thanks}
        </p>
      ) : null}
      <div>{children}</div>
    </div>
  )
}
