import CircleCheck from "lucide-react/icons/circle-check"
import CircleX from "lucide-react/icons/circle-x"
import LoaderCircle from "lucide-react/icons/loader-circle"
import TriangleAlert from "lucide-react/icons/triangle-alert"

import { copy } from "@/lib/copy"
import { cn } from "@/lib/utils"

const STATUSES = {
  passed: { Icon: CircleCheck, tone: "text-success", word: copy.status.passed },
  approved: {
    Icon: CircleCheck,
    tone: "text-success",
    word: copy.status.approved,
  },
  failed: { Icon: CircleX, tone: "text-danger", word: copy.status.failed },
  changes: {
    Icon: TriangleAlert,
    tone: "text-warning",
    word: copy.status.changesRequested,
  },
  running: {
    Icon: LoaderCircle,
    tone: "text-info",
    word: copy.status.running,
  },
  inProgress: {
    Icon: LoaderCircle,
    tone: "text-info",
    word: copy.status.inProgress,
  },
} as const

export type StatusKind = keyof typeof STATUSES

/** Status = icon + word + colour, per the design system. */
export function StatusLabel({
  kind,
  className,
}: {
  kind: StatusKind
  className?: string
}) {
  const { Icon, tone, word } = STATUSES[kind]
  const spins = kind === "running" || kind === "inProgress"
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-caption",
        tone,
        className
      )}
    >
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn("size-4", spins && "animate-spin")}
      />
      {word}
    </span>
  )
}
