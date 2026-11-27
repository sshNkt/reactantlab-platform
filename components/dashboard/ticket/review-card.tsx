import { Check, CircleX, Minus, TriangleAlert } from "lucide-react"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { StatusLabel } from "@/components/landing/status-label"
import { copy, dashboardCopy } from "@/lib/copy"
import { formatRelativeTime } from "@/lib/dashboard/relative-time"
import type { ReviewDetail, RubricLevel } from "@/lib/dashboard/types"
import type { ApprovedNote } from "@/lib/reviews/screen"
import { cn } from "@/lib/utils"

const { ticket } = dashboardCopy

const LEVEL = {
  good: { Icon: Check, tone: "text-success", word: ticket.levels.good },
  improve: { Icon: Minus, tone: "text-info", word: ticket.levels.improve },
  attention: { Icon: TriangleAlert, tone: "text-warning", word: ticket.levels.attention },
} as const satisfies Record<RubricLevel, unknown>

const NOTE_TEXT: Record<ApprovedNote, string> = { limit: ticket.reviewLimit, offline: ticket.aiOffline, "too-big": ticket.reviewTooBig }

type Props = {
  status: "approved" | "changes-requested"
  at: string
  now: Date
  detail?: ReviewDetail | null
  note?: ApprovedNote | null
  /** Hard block (tests or CI changed): red banner under the header. */
  block?: string
}

/** One review by Ana: header, then (as the state allows) the analysis, a note or a hard block. All texts are plain text nodes. */
export function ReviewCard({ status, at, now, detail = null, note = null, block }: Props) {
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PersonaAvatar persona="ana" name={copy.personas.ana.name} className="size-6" />
        <span className="text-h3 text-ink">{copy.personas.ana.name}</span>
        <StatusLabel kind={status === "approved" ? "approved" : "changes"} />
        <time dateTime={at} className="text-caption text-ink-muted">
          {formatRelativeTime(at, now)}
        </time>
      </div>
      {block ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger bg-bg p-3">
          <CircleX aria-hidden="true" strokeWidth={1.5} className="mt-1 size-4 shrink-0 text-danger" />
          <p className="text-body-sm text-ink">{block}</p>
        </div>
      ) : null}
      {note ? <p className="text-body-sm text-ink-muted">{NOTE_TEXT[note]}</p> : null}
      {detail ? <Analysis detail={detail} /> : null}
    </div>
  )
}

function Analysis({ detail }: { detail: ReviewDetail }) {
  return (
    <>
      <p className="text-body text-ink">{detail.summary}</p>
      {detail.remarks.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {detail.remarks.map((remark, index) => (
            <li key={index} className="text-body-sm text-ink">
              {remark.text}
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="flex flex-col gap-2">
        {detail.rubrics.map((rubric) => {
          const { Icon, tone, word } = LEVEL[rubric.level]
          return (
            <li key={rubric.key} className="flex items-start gap-2">
              <Icon aria-hidden="true" strokeWidth={1.5} className={cn("mt-1 size-4 shrink-0", tone)} />
              <div className="flex min-w-0 flex-col">
                <span className="text-body-sm text-ink">
                  {ticket.rubrics[rubric.key]}
                  <span className={cn("ml-2 text-caption", tone)}>{word}</span>
                </span>
                {rubric.comment ? <span className="text-body-sm text-ink-muted">{rubric.comment}</span> : null}
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}
