import { CircleCheck, CircleDashed, CircleX } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import type { CriterionResult, MockCriterion, MockTestRun } from "@/lib/mock"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { cn } from "@/lib/utils"

const { ticket } = dashboardCopy

const RESULT = {
  "not-run": { Icon: CircleDashed, tone: "text-ink-muted", word: ticket.notRun },
  passed: { Icon: CircleCheck, tone: "text-success", word: ticket.passed },
  failed: { Icon: CircleX, tone: "text-danger", word: ticket.failed },
} as const satisfies Record<CriterionResult, unknown>

type Props = {
  description: string
  specLink: string
  criteria: ReadonlyArray<MockCriterion>
  run: MockTestRun
}

/** Description, acceptance criteria with test results, summary line and logs link. */
export function Criteria({ description, specLink, criteria, run }: Props) {
  const passed = criteria.filter((criterion) => criterion.result === "passed").length
  return (
    <section aria-labelledby="criteria-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="text-body text-ink">{description}</p>
        <p className="font-mono text-mono-sm text-ink-muted">{specLink}</p>
      </div>
      <div className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
        <h2 id="criteria-title" className="text-caption text-ink-muted">
          {ticket.criteria}
        </h2>
        <p className="font-mono text-mono-sm text-ink-muted">
          {ticket.testSummary(passed, criteria.length, run.time, run.attempt)}
        </p>
        <ul className="flex flex-col gap-3">
          {criteria.map((criterion) => {
            const { Icon, tone, word } = RESULT[criterion.result]
            return (
              <li key={criterion.text} className="flex items-start gap-2">
                <Icon aria-hidden="true" strokeWidth={1.5} className={cn("mt-1 size-4 shrink-0", tone)} />
                <div className="flex min-w-0 flex-col">
                  <span className="text-body text-ink">
                    {criterion.text}
                    <span className={cn("ml-2 text-caption", tone)}>{word}</span>
                  </span>
                  {criterion.result === "failed" && criterion.detail ? (
                    <span className="font-mono text-mono-sm text-ink-muted">{criterion.detail}</span>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
        <div>
          <LinkButton href={run.logsHref} external variant="secondary">
            {ticket.viewLogs}
          </LinkButton>
        </div>
      </div>
    </section>
  )
}
