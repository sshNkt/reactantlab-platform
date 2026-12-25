import { CircleCheck, CircleDashed, CircleMinus, CircleX, TriangleAlert } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { CriterionRow, CriterionState, Notice } from "@/lib/dashboard/criteria-view"
import { CommandLine } from "@/components/dashboard/shared/command-line"
import { InlineText } from "@/components/dashboard/shared/inline-text"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { TestSummary } from "./test-summary"
import { cn } from "@/lib/utils"

const { ticket } = dashboardCopy

const RESULT = {
  "not-run": { Icon: CircleDashed, tone: "text-ink-muted", word: ticket.notRun },
  "not-counted": { Icon: CircleMinus, tone: "text-ink-muted", word: ticket.notCounted },
  passed: { Icon: CircleCheck, tone: "text-success", word: ticket.passed },
  failed: { Icon: CircleX, tone: "text-danger", word: ticket.failed },
  skipped: { Icon: CircleMinus, tone: "text-ink-muted", word: ticket.skipped },
} as const satisfies Record<CriterionState, unknown>

type Props = {
  description: string
  criteria: ReadonlyArray<CriterionRow>
  /** Counts and time of the current report; null while there is none (or instead of it a notice is shown). */
  summary: { passed: number; total: number; completedAt: string; attempt: number } | null
  notice: Notice | null
  logsHref: string | null
  /** `https://github.com/<owner>/<repo>` of the student: docs links lead to files there; null: shown as code. */
  repoUrl: string | null
}

/** Description, acceptance criteria with test results, summary line (or a notice) and logs link. */
export function Criteria({ description, criteria, summary, notice, logsHref, repoUrl }: Props) {
  return (
    <section aria-labelledby="criteria-title" className="flex flex-col gap-4">
      <p className="text-body text-ink"><InlineText text={description} repoUrl={repoUrl} /></p>
      <div className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
        <h2 id="criteria-title" className="text-caption text-ink-muted">
          {ticket.criteria}
        </h2>
        {notice ? (
          <div className={cn("flex flex-col gap-3 rounded-md border p-3", notice.hard ? "border-danger" : "border-border")}>
            <p className="flex items-start gap-2 text-body-sm text-ink">
              <TriangleAlert
                aria-hidden="true"
                strokeWidth={1.5}
                className={cn("mt-1 size-4 shrink-0", notice.hard ? "text-danger" : "text-ink-muted")}
              />
              {notice.text}
            </p>
            {notice.commands ? (
              <div className="flex min-w-0 flex-col gap-2">
                {notice.commands.map((command) => (
                  <CommandLine key={command} command={command} />
                ))}
              </div>
            ) : null}
          </div>
        ) : summary ? (
          <TestSummary {...summary} />
        ) : null}
        <ul className="flex flex-col gap-3">
          {criteria.map((criterion) => {
            const { Icon, tone, word } = RESULT[criterion.state]
            return (
              <li key={criterion.id} className="flex items-start gap-2">
                <Icon aria-hidden="true" strokeWidth={1.5} className={cn("mt-1 size-4 shrink-0", tone)} />
                <div className="flex min-w-0 flex-col">
                  <span className={cn("text-body text-ink", criterion.text === criterion.id && "font-mono text-mono-sm")}>
                    {criterion.text === criterion.id ? criterion.text : <InlineText text={criterion.text} repoUrl={repoUrl} />}
                    <span className={cn("ml-2 text-caption", tone)}>{word}</span>
                  </span>
                  {criterion.state === "failed" && criterion.detail ? (
                    <span className="font-mono text-mono-sm text-ink-muted">{criterion.detail}</span>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
        {logsHref ? (
          <div>
            <LinkButton href={logsHref} external variant="secondary">
              {ticket.viewLogs}
            </LinkButton>
          </div>
        ) : null}
      </div>
    </section>
  )
}
