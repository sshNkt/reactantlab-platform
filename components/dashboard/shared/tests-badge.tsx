import { CircleAlert, CircleCheck, CircleX, LoaderCircle } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { TestsState } from "@/lib/dashboard/ticket-view"
import { cn } from "@/lib/utils"

const VIEW = {
  passed: { Icon: CircleCheck, tone: "text-success", word: dashboardCopy.board.tests.passed },
  failed: { Icon: CircleX, tone: "text-danger", word: dashboardCopy.board.tests.failed },
  running: { Icon: LoaderCircle, tone: "text-ink-muted", word: dashboardCopy.board.tests.running },
  error: { Icon: CircleAlert, tone: "text-ink-muted", word: dashboardCopy.board.tests.error },
} as const

/**
 * Tests state of a pull request: icon + word + colour. Error is muted, and danger only for a hard block
 * (`hard`: tests or CI changed), as in the status colour table of the design.
 */
export function TestsBadge({ state, hard = false }: { state: TestsState; hard?: boolean }) {
  const { Icon, tone, word } = VIEW[state]
  return (
    <span className={cn("inline-flex items-center gap-1 text-caption", state === "error" && hard ? "text-danger" : tone)}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn("size-4", state === "running" && "animate-spin motion-reduce:animate-none")}
      />
      {word}
    </span>
  )
}
