"use client"

import { useInView, useReducedMotion } from "motion/react"
import { useEffect, useRef, useState } from "react"

import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { StatusLabel } from "@/components/landing/status-label"
import { copy } from "@/lib/copy"
import { cn } from "@/lib/utils"

// One pass when the steps enter the viewport: tests Running -> Passed,
// then the Approved mark appears.
const PASS_AT_MS = 900
const APPROVE_AT_MS = 1900

type Phase = "idle" | "passed" | "approved"

export function StepsTimeline() {
  const { how } = copy
  const listRef = useRef<HTMLOListElement>(null)
  const inView = useInView(listRef, { once: true, amount: 0.4 })
  const reduced = useReducedMotion()
  const [stage, setStage] = useState<Phase>("idle")

  useEffect(() => {
    if (!inView || reduced) return
    const pass = setTimeout(() => setStage("passed"), PASS_AT_MS)
    const approve = setTimeout(() => setStage("approved"), APPROVE_AT_MS)
    return () => {
      clearTimeout(pass)
      clearTimeout(approve)
    }
  }, [inView, reduced])

  const passed = stage !== "idle"
  const approved = stage === "approved"

  const fragments = [
    <StandupFragment key="standup" />,
    <Fragment key="ticket">
      <span className="text-mono-sm text-ink">{how.stepTicket}</span>
      <span className="text-ink-muted" aria-hidden="true">
        ·
      </span>
      <StatusLabel kind="inProgress" />
    </Fragment>,
    <Fragment key="pr">
      <PrLine passed={passed} className="motion-reduce:hidden" />
      <PrLine passed className="hidden motion-reduce:contents" />
    </Fragment>,
    <Fragment
      key="approved-wrap"
      className={cn(
        "transition-[opacity] duration-200 ease-out motion-reduce:opacity-100",
        approved ? "opacity-100" : "opacity-0"
      )}
    >
      <ApprovedLine
        visible={approved}
        className="motion-reduce:hidden"
      />
      <ApprovedLine visible className="hidden motion-reduce:contents" />
    </Fragment>,
  ]

  return (
    <ol
      ref={listRef}
      aria-label={how.stepsLabel}
      className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4"
    >
      {how.steps.map((step, index) => (
        <li key={step.title} className="flex flex-col gap-3">
          <span className="text-mono-sm text-ink-muted">
            {String(index + 1).padStart(2, "0")}
          </span>
          <h3 className="text-h3 text-ink">{step.title}</h3>
          <p className="text-body text-ink-muted">{step.text}</p>
          {fragments[index]}
        </li>
      ))}
    </ol>
  )
}

function Fragment({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "mt-auto flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-surface px-3 py-2",
        className
      )}
    >
      {children}
    </div>
  )
}

function StandupFragment() {
  return (
    <div className="mt-auto flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <PersonaAvatar
          persona="ana"
          name={copy.personas.ana.name}
          className="size-6"
        />
        <span className="text-h3 text-ink">{copy.personas.ana.name}</span>
        <span className="text-body-sm text-ink-muted">
          {copy.personas.ana.role}
        </span>
      </div>
      <p className="text-body text-ink">{copy.how.standupLine}</p>
    </div>
  )
}

// Reduced motion shows the final copy via CSS (motion-reduce:), so it is
// right before hydration; the animated copy is display:none there.
function PrLine({
  passed,
  className,
}: {
  passed: boolean
  className?: string
}) {
  return (
    <span className={cn("contents", className)}>
      <span className="text-mono-sm text-ink">{copy.how.stepBranch}</span>
      <span className="text-ink-muted" aria-hidden="true">
        ·
      </span>
      {passed ? (
        <span className="inline-flex items-center gap-1">
          <StatusLabel kind="passed" className="sr-only" />
          <span className="text-mono-sm text-success">
            {copy.how.stepPassedCount}
          </span>
        </span>
      ) : (
        <StatusLabel kind="running" />
      )}
    </span>
  )
}

function ApprovedLine({
  visible,
  className,
}: {
  visible: boolean
  className?: string
}) {
  return (
    <span
      aria-hidden={!visible}
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 transition-[opacity] duration-200 ease-out",
        visible ? "opacity-100" : "opacity-0",
        className
      )}
    >
      <StatusLabel kind="approved" />
      <span className="text-body-sm text-ink">{copy.how.stepApprovedLine}</span>
    </span>
  )
}
