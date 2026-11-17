import { CircleCheck, CircleX, LoaderCircle } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { TestsState } from "@/lib/mock"
import { cn } from "@/lib/utils"

const VIEW = {
  passed: { Icon: CircleCheck, tone: "text-success", word: dashboardCopy.board.tests.passed },
  failed: { Icon: CircleX, tone: "text-danger", word: dashboardCopy.board.tests.failed },
  running: { Icon: LoaderCircle, tone: "text-ink-muted", word: dashboardCopy.board.tests.running },
} as const

/** Tests state of a pull request: icon + word + colour. */
export function TestsBadge({ state, className }: { state: TestsState; className?: string }) {
  const { Icon, tone, word } = VIEW[state]
  return (
    <span className={cn("inline-flex items-center gap-1 text-caption", tone, className)}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn("size-4", state === "running" && "animate-spin motion-reduce:animate-none")}
      />
      {word}
    </span>
  )
}
