"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { markWelcomeSeen, shouldOpenWelcome } from "@/lib/dashboard/welcome"

const { welcome } = dashboardCopy.nextStep

const storage = (): Storage | null => (typeof window === "undefined" ? null : window.localStorage)

/**
 * "How it works" link plus the three-slide welcome dialog (RL-66). The server renders it closed; after mount it opens by itself once per user
 * (the mark is set when it opens). "Skip" and "Let's start" only close it: the project starts with its own button.
 */
export function WelcomeDialog({ userId }: { userId: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const linkRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const moved = useRef(false)
  const [index, setIndex] = useState(0)
  const headingId = useId()
  const textId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open || !shouldOpenWelcome(storage, userId)) return
    markWelcomeSeen(storage, userId)
    dialog.showModal()
  }, [userId])

  // After the student's own move the pressed button may be gone from the new slide: focus goes to the heading.
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    headingRef.current?.focus()
  }, [index])

  const go = (to: number) => {
    moved.current = true
    setIndex(to)
  }
  const open = () => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    setIndex(0)
    dialog.showModal()
  }
  const close = () => dialogRef.current?.close()

  const last = welcome.slides.length - 1
  const slide = welcome.slides[index] ?? welcome.slides[0]
  return (
    <>
      <Button ref={linkRef} type="button" variant="link" className="px-0" aria-haspopup="dialog" onClick={open}>
        {welcome.open}
      </Button>
      <dialog
        ref={dialogRef}
        aria-labelledby={headingId}
        onClose={() => {
          setIndex(0)
          linkRef.current?.focus()
        }}
        className="m-auto w-11/12 max-w-md rounded-lg border border-border bg-surface-raised p-0 text-ink shadow-popover backdrop:bg-bg/80"
      >
        <div className="flex flex-col gap-6 p-6">
          <div className="flex flex-col gap-3">
            <div aria-hidden="true" className="flex gap-2">
              {welcome.slides.map((s, i) => (
                <span key={s.title} className={i === index ? "h-1 w-6 rounded-sm bg-primary" : "h-1 w-6 rounded-sm bg-border"} />
              ))}
            </div>
            <h2 id={headingId} ref={headingRef} tabIndex={-1} aria-describedby={textId} className="pt-3 text-h1 text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {slide.title}
            </h2>
            <p id={textId} className="min-h-28 text-body text-ink-muted">
              {slide.text}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {index < last ? (
              <Button type="button" onClick={() => go(index + 1)}>
                {welcome.next}
              </Button>
            ) : (
              <Button type="button" onClick={close}>
                {welcome.finish}
              </Button>
            )}
            {index > 0 ? (
              <Button type="button" variant="secondary" onClick={() => go(index - 1)}>
                {welcome.back}
              </Button>
            ) : null}
            {index < last ? (
              <Button type="button" variant="link" className="ml-auto px-0" onClick={close}>
                {welcome.skip}
              </Button>
            ) : null}
          </div>
        </div>
      </dialog>
    </>
  )
}
