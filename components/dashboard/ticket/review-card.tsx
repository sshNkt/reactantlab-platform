import { Check, CircleX, Minus, TriangleAlert } from "lucide-react"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { StatusLabel } from "@/components/landing/status-label"
import { copy, dashboardCopy } from "@/lib/copy"
import { formatRelativeTime } from "@/lib/dashboard/relative-time"
import { MOCK_NOW, type MockReview, type RubricLevel } from "@/lib/mock"
import { cn } from "@/lib/utils"

const { ticket } = dashboardCopy

const LEVEL = {
  good: { Icon: Check, tone: "text-success", word: ticket.levels.good },
  improve: { Icon: Minus, tone: "text-info", word: ticket.levels.improve },
  attention: { Icon: TriangleAlert, tone: "text-warning", word: ticket.levels.attention },
} as const satisfies Record<RubricLevel, unknown>

/** One review by Ana: header, summary, optional hard block, five rubrics. */
export function ReviewCard({ review, className }: { review: MockReview; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 rounded-md border border-border bg-surface p-4", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PersonaAvatar persona="ana" name={copy.personas.ana.name} className="size-6" />
        <span className="text-h3 text-ink">{copy.personas.ana.name}</span>
        <StatusLabel kind={review.status === "approved" ? "approved" : "changes"} />
        <time dateTime={review.at} className="text-caption text-ink-muted">
          {formatRelativeTime(review.at, MOCK_NOW)}
        </time>
      </div>
      <p className="text-body text-ink">{review.summary}</p>
      {review.block ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger bg-bg p-3">
          <CircleX aria-hidden="true" strokeWidth={1.5} className="mt-1 size-4 shrink-0 text-danger" />
          <p className="text-body-sm text-ink">{review.block.explanation}</p>
        </div>
      ) : null}
      <ul className="flex flex-col gap-2">
        {review.rubrics.map((rubric) => {
          const { Icon, tone, word } = LEVEL[rubric.level]
          return (
            <li key={rubric.key} className="flex items-start gap-2">
              <Icon aria-hidden="true" strokeWidth={1.5} className={cn("mt-1 size-4 shrink-0", tone)} />
              <div className="flex min-w-0 flex-col">
                <span className="text-body-sm text-ink">
                  {ticket.rubrics[rubric.key]}
                  <span className={cn("ml-2 text-caption", tone)}>{word}</span>
                </span>
                <span className="text-body-sm text-ink-muted">{rubric.comment}</span>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
