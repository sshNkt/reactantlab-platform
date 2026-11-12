"use client"

import CircleCheck from "lucide-react/icons/circle-check"
import CircleX from "lucide-react/icons/circle-x"
import { useReducedMotion } from "motion/react"
import { useEffect, useState } from "react"

import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { StatusLabel } from "@/components/landing/status-label"
import { copy } from "@/lib/copy"
import { cn } from "@/lib/utils"

// Story in ~4 s, played once: 0 failed -> PASS_AT test turns green ->
// APPROVE_AT Ana changes the label to Approved.
const PASS_AT_MS = 1600
const APPROVE_AT_MS = 3200

type Phase = "failed" | "passed" | "approved"

/** Hero mockup of ticket SLOT-103, built as HTML (not an image). */
export function TicketMock() {
  const reduced = useReducedMotion()
  const [stage, setStage] = useState<Phase>("failed")

  useEffect(() => {
    if (reduced) return
    const pass = setTimeout(() => setStage("passed"), PASS_AT_MS)
    const approve = setTimeout(() => setStage("approved"), APPROVE_AT_MS)
    return () => {
      clearTimeout(pass)
      clearTimeout(approve)
    }
  }, [reduced])

  const { ticket } = copy
  const lastIndex = ticket.criteria.length - 1
  // With prefers-reduced-motion the final state is shown by CSS alone
  // (motion-reduce:), so it is correct before hydration. The animated
  // variant is display:none there, so screen readers see one copy only.
  const animated = "motion-reduce:hidden"
  const finalOnly = "hidden motion-reduce:flex"

  return (
    <article
      aria-label={`${ticket.code} ${ticket.title}`}
      className="rounded-lg border border-border bg-surface p-4 sm:p-6"
    >
      <header>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-mono-sm text-ink-muted">{ticket.code}</span>
          <p className="text-h2 text-ink">{ticket.title}</p>
        </div>
      </header>

      <p className="mt-6 text-caption text-ink-muted">
        {ticket.criteriaLabel}
      </p>
      <ul className="mt-2 flex flex-col gap-3">
        {ticket.criteria.slice(0, lastIndex).map((criterion) => (
          <Criterion key={criterion.text} text={criterion.text} failing={false} />
        ))}
        <Criterion
          text={ticket.criteria[lastIndex].text}
          failing={stage === "failed"}
          showDetail
          className={animated}
        />
        <Criterion
          text={ticket.criteria[lastIndex].text}
          failing={false}
          showDetail
          className={finalOnly}
        />
      </ul>

      <Review phase={stage} className={animated} />
      <Review phase="approved" className={finalOnly} />
    </article>
  )
}

function Criterion({
  text,
  failing,
  showDetail = false,
  className,
}: {
  text: string
  failing: boolean
  showDetail?: boolean
  className?: string
}) {
  const Icon = failing ? CircleX : CircleCheck
  return (
    <li className={cn("flex items-start gap-2", className)}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn(
          "mt-1 size-4 shrink-0",
          failing ? "text-danger" : "text-success"
        )}
      />
      <div className="flex min-w-0 flex-col">
        <span className="text-body text-ink">
          <span className="sr-only">
            {failing ? copy.status.failed : copy.status.passed}:{" "}
          </span>
          {text}
        </span>
        {showDetail ? (
          <span
            aria-hidden={!failing}
            className={cn(
              "text-mono-sm text-ink-muted transition-[opacity] duration-200 ease-out",
              failing ? "opacity-100" : "opacity-0"
            )}
          >
            {copy.ticket.failDetail}
          </span>
        ) : null}
      </div>
    </li>
  )
}

function Review({
  phase,
  className,
}: {
  phase: Phase
  className?: string
}) {
  const approved = phase === "approved"
  return (
    <div
      className={cn(
        "mt-6 flex flex-col gap-2 rounded-lg border border-border bg-bg p-4",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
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
        <StatusLabel kind={approved ? "approved" : "changes"} />
      </div>
      <p className="text-body text-ink">
        {approved ? copy.ticket.approvedComment : copy.ticket.comment}
      </p>
    </div>
  )
}
