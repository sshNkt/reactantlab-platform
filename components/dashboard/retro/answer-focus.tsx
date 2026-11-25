"use client"

import { useEffect } from "react"

let focusAfterAnswer = false

/** Called when the feedback form is submitted: the form disappears from the page, so focus must move on. */
export function markAnswerSubmitted() {
  focusAfterAnswer = true
}

export function clearAnswerSubmitted() {
  focusAfterAnswer = false
}

/** Wraps what appears after Send or Skip; takes focus once if the answer was just submitted (not on a plain page load). */
export function AnswerFocus({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (!focusAfterAnswer) return
    focusAfterAnswer = false
    document.getElementById("retro-after-answer")?.focus()
  }, [])
  return (
    <div id="retro-after-answer" tabIndex={-1} className="flex flex-col gap-8 outline-offset-4">
      {children}
    </div>
  )
}
