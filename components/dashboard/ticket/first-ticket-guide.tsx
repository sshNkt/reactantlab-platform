"use client"

import { useEffect, useId, useRef, useSyncExternalStore } from "react"
import { CommandLine } from "@/components/dashboard/shared/command-line"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { GUIDE_STEPS, parseGuideState, readGuideRaw, serializeGuideState, writeGuideRaw, type GuideState, type GuideStep } from "@/lib/dashboard/first-ticket-guide"
import { StepHintBlock } from "./step-hint-block"

const { guide } = dashboardCopy.ticket

const listeners = new Set<() => void>()
/** Raw values written in this tab; wins over the storage, so the guide still moves when the storage refuses writes. */
const memory = new Map<string, string>()

const storage = (): Storage | null => (typeof window === "undefined" ? null : window.localStorage)

/** Only this tab's own notifications: tabs are not synced with each other (after the first write the tab's memory wins over the storage anyway). */
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const snapshotOf = (runId: string): string | null => memory.get(runId) ?? readGuideRaw(storage, runId)

function save(runId: string, state: GuideState) {
  memory.set(runId, serializeGuideState(state))
  writeGuideRaw(storage, runId, state)
  listeners.forEach((l) => l())
}

type Props = {
  /** `sprint_runs.id`: the storage key. */
  runId: string
  steps: ReadonlyArray<GuideStep>
  /** The ordinary hint of the current step: shown in place of the guide while it is skipped. */
  hint?: { text: string; command?: string }
}

/** Step-by-step guide under the six steps of the first ticket. The server renders step 1; the saved step is picked up after hydration. */
export function FirstTicketGuide({ runId, steps, hint }: Props) {
  const raw = useSyncExternalStore(subscribe, () => snapshotOf(runId), () => null)
  const state = parseGuideState(raw)
  const stepOfId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  // Where the focus goes after the student's own action: the clicked button may be gone from the new view.
  const focusNext = useRef<"heading" | "toggle" | null>(null)

  useEffect(() => {
    const target = focusNext.current === "heading" ? headingRef.current : focusNext.current === "toggle" ? toggleRef.current : null
    focusNext.current = null
    target?.focus()
  }, [state.step, state.hidden])

  const go = (step: number) => {
    focusNext.current = "heading"
    save(runId, { step, hidden: false })
  }
  const setHidden = (hidden: boolean) => {
    focusNext.current = hidden ? "toggle" : "heading"
    save(runId, { step: state.step, hidden })
  }

  if (state.hidden) {
    return (
      <div className="flex flex-col items-start gap-2">
        {hint ? <StepHintBlock hint={hint} /> : null}
        <Button ref={toggleRef} type="button" variant="link" size="sm" className="px-0" onClick={() => setHidden(false)}>
          {guide.show}
        </Button>
      </div>
    )
  }

  const step = steps[state.step - 1] ?? steps[0]
  return (
    <section aria-labelledby="first-ticket-guide-title" className="flex flex-col gap-4 rounded-lg border border-primary bg-surface p-4">
      <div className="flex flex-col gap-1">
        <p id={stepOfId} className="text-mono-sm text-primary">{guide.stepOf(state.step, GUIDE_STEPS)}</p>
        <h2 id="first-ticket-guide-title" ref={headingRef} tabIndex={-1} aria-describedby={stepOfId} className="text-h3 text-ink">
          {step.title}
        </h2>
        <p className="text-body break-words text-ink">{step.text}</p>
      </div>
      {step.commands.length > 0 ? (
        <div className="flex flex-col gap-2">
          {step.commands.map((command) => (
            <CommandLine key={command} command={command} />
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {state.step < GUIDE_STEPS ? (
          <Button type="button" onClick={() => go(state.step + 1)}>
            {guide.next}
          </Button>
        ) : null}
        {state.step > 1 ? (
          <Button type="button" variant="secondary" onClick={() => go(state.step - 1)}>
            {guide.back}
          </Button>
        ) : null}
        <Button type="button" variant="link" className="ml-auto px-0" onClick={() => setHidden(true)}>
          {guide.skip}
        </Button>
      </div>
    </section>
  )
}
