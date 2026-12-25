import { Check, CircleX } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { StepKey, StepState } from "@/lib/dashboard/ticket-view"
import { StepHintBlock } from "./step-hint-block"
import { cn } from "@/lib/utils"

const { ticket } = dashboardCopy

const BAR = {
  done: "border-ink-muted",
  current: "border-primary",
  failed: "border-danger",
  todo: "border-border",
} as const

const SR_STATUS = {
  done: dashboardCopy.ticketStatus.done,
  todo: dashboardCopy.ticketStatus.todo,
  failed: dashboardCopy.board.tests.failed,
  current: null,
} as const

type Step = { key: StepKey; state: StepState }

function Marker({ state, index }: { state: StepState; index: number }) {
  if (state === "done") return <Check aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink" />
  if (state === "failed") return <CircleX aria-hidden="true" strokeWidth={1.5} className="size-4 text-danger" />
  return (
    <span
      aria-hidden="true"
      className={cn("text-mono-sm", state === "current" ? "text-primary" : "text-ink-subtle")}
    >
      {index + 1}
    </span>
  )
}

type Props = {
  steps: ReadonlyArray<Step>
  hint?: { text: string; command?: string }
  /** RL-55: the finale of a Done ticket; takes the place of the hint. */
  finale?: { line: string; action: React.ReactNode } | null
  /** RL-66: the guide of the first ticket; takes the place of the hint (it shows the hint itself when skipped). */
  guide?: React.ReactNode
  /** RL-66: the card of the PR, Tests and Merge steps; takes the place of the hint (after the guide and the finale). */
  card?: React.ReactNode
}

/** Six steps ticked off by GitHub events; the current one is accent, a red Tests step is danger. */
export function ProgressSteps({ steps, hint, finale, guide, card }: Props) {
  return (
    <section className="flex flex-col gap-4">
      <ol className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-6">
        {steps.map((step, index) => (
          <li
            key={step.key}
            aria-current={step.state === "current" || step.state === "failed" ? "step" : undefined}
            className={cn("flex flex-col gap-2 border-t-2 pt-2", BAR[step.state])}
          >
            <Marker state={step.state} index={index} />
            <span
              className={cn(
                "text-body-sm",
                step.state === "todo" ? "text-ink-muted" : "text-ink",
                step.state === "current" && "text-primary"
              )}
            >
              {ticket.steps[step.key]}
              {SR_STATUS[step.state] ? <span className="sr-only"> ({SR_STATUS[step.state]})</span> : null}
            </span>
          </li>
        ))}
      </ol>
      {guide ? (
        guide
      ) : finale ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-body text-ink">{finale.line}</p>
          {finale.action}
        </div>
      ) : card ? (
        card
      ) : hint ? (
        <StepHintBlock hint={hint} />
      ) : null}
    </section>
  )
}
