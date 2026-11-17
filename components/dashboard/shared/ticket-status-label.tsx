import { CircleCheck, CircleDashed, CircleDot, LoaderCircle } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { TicketStatus } from "@/lib/mock"
import { cn } from "@/lib/utils"

const VIEW = {
  done: { Icon: CircleCheck, tone: "text-success", word: dashboardCopy.ticketStatus.done },
  "in-review": { Icon: CircleDot, tone: "text-info", word: dashboardCopy.ticketStatus.inReview },
  "in-progress": { Icon: LoaderCircle, tone: "text-warning", word: dashboardCopy.ticketStatus.inProgress },
  todo: { Icon: CircleDashed, tone: "text-ink-muted", word: dashboardCopy.ticketStatus.todo },
} as const

/** Ticket status: icon + word + colour (design system, "Статусы"). */
export function TicketStatusLabel({ status, className }: { status: TicketStatus; className?: string }) {
  const { Icon, tone, word } = VIEW[status]
  return (
    <span className={cn("inline-flex items-center gap-1 text-caption", tone, className)}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn("size-4", status === "in-progress" && "animate-spin motion-reduce:animate-none")}
      />
      {word}
    </span>
  )
}
