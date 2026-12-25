import { dashboardCopy } from "@/lib/copy"
import { startOverOf, ticketCommands } from "@/lib/dashboard/ticket-commands"
import { stepHint } from "@/lib/dashboard/step-hint"
import { criteriaRows, noticeOf } from "@/lib/dashboard/criteria-view"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { currentReport, currentStepKey, isHardBlock, stepsOf, testsStateOf, typeKeyOf, uiStatusOf } from "@/lib/dashboard/ticket-view"
import { repoUrlFromName } from "@/lib/projects/repo-url"
import type { ReviewScreen } from "@/lib/reviews/read"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { sprintEndView } from "@/components/dashboard/shared/sprint-end-view"
import type { TicketFinale } from "@/lib/dashboard/ticket-finale"
import { FirstTicketGuide } from "./first-ticket-guide"
import { guideSteps, showFirstTicketGuide } from "@/lib/dashboard/first-ticket-guide"
import { stepCardOf } from "@/lib/dashboard/step-card"
import { StepCard } from "./step-card"
import { AiTip } from "./ai-tip"
import { Commands } from "./commands"
import { Criteria } from "./criteria"
import { KaiChat, type ChatView } from "./kai-chat"
import { MarkRead } from "./mark-read"
import { PrBlock } from "./pr-block"
import { ProgressSteps } from "./progress-steps"
import { ReviewSection } from "./review-section"
import { TicketHeader } from "./ticket-header"

type Props = {
  ticket: TicketItem
  /** Code of the previous ticket while this one is locked. */
  opensAfter: string | null
  /** `owner/name` of the user's repository. */
  repo: string | null
  /** `projects.ticket_prefix`, e.g. SLOT. */
  ticketPrefix: string
  /** Chat with Kai: messages and counter. Undefined = the chat is hidden (no AI key). */
  chat?: ChatView
  /** Ana's review (card state and earlier reviews), loaded on the server. Undefined = nothing to show (not loaded or none). */
  review?: ReviewScreen
  /** The time of the render, for the relative times. */
  now?: Date
  /** RL-55: what to show under the steps of a Done ticket (`pickTicketFinale`); null/absent = nothing. */
  finale?: TicketFinale | null
  /** RL-66: `sprint_runs.id` and the number of the sprint; the guide of the first ticket needs both. Absent = no guide. */
  sprintRun?: { id: string; position: number }
  /** RL-66: the server has an AI key (Ana reviews with comments). The card of the Merge step promises her comments only when true. */
  aiEnabled?: boolean
  /** RL-66: reviews per ticket run (`TICKET_LIMITS.review`, from the page). Default 0: card 4 is not shown without it. */
  reviewLimit?: number
}

/** Line and button of the finale; the sprint-end variants are the same as on Home. */
function finaleView(finale: TicketFinale, repoUrl: string | null): { line: string; action: React.ReactNode } {
  if (finale.key === "next-ticket") {
    return {
      line: dashboardCopy.ticket.finale.done(finale.done),
      action: <LinkButton href={`/app/ticket?ticket=${encodeURIComponent(finale.next)}`}>{dashboardCopy.ticket.finale.next(finale.next)}</LinkButton>,
    }
  }
  return sprintEndView(finale, repoUrl)
}

/** Ticket screen: wide left column, sticky right column (AI tip when set, Commands). One column on mobile. */
export function TicketScreen({ ticket, opensAfter, repo, ticketPrefix, chat, review, now = new Date(), finale = null, sprintRun, aiEnabled = false, reviewLimit = 0 }: Props) {
  const locked = ticket.status === "locked"
  const repoUrl = repoUrlFromName(repo)
  const report = currentReport(ticket)
  const steps = stepsOf(ticket, !locked)
  const hint = stepHint(currentStepKey(steps), ticket.branchName, ticket.type)

  const guide =
    sprintRun && showFirstTicketGuide({ sprintPosition: sprintRun.position, ticket }) ? (
      <FirstTicketGuide
        runId={sprintRun.id}
        steps={guideSteps({ repo, repoUrl, branch: ticket.branchName, code: ticket.code })}
        hint={hint}
      />
    ) : null

  const commands = ticketCommands(ticket.type, ticket.branchName, repoUrl)
  const startOver = startOverOf({ type: ticket.type, status: ticket.status, branch: ticket.branch, branchName: ticket.branchName })
  // A PR merged without passing tests: the ticket is open again and has no PR until a new one is linked.
  const mergedUnpassed = ticket.mergedUnpassedPr !== null && ticket.pr_number === null && ticket.status !== "done"
  const notice = mergedUnpassed ? { text: dashboardCopy.ticket.notices.mergedUnpassed, hard: false } : noticeOf(report, ticket.code, ticketPrefix, ticket.type)
  const stepCard = stepCardOf({ ticket, steps, notice, mergedUnpassed, review, repoUrl, aiEnabled, reviewLimit, hint })
  const summary =
    report && !notice ? { passed: report.passed, total: report.total, completedAt: report.run.completed_at, attempt: ticket.attempts } : null
  const logsHref = report?.run.url?.startsWith("https://github.com/") ? report.run.url : null

  return (
    <div className="flex flex-col gap-8 lg:flex-row">
      {!locked && ticket.read_at === null ? <MarkRead code={ticket.code} /> : null}
      <div className="flex min-w-0 max-w-ticket flex-1 flex-col gap-6">
        <TicketHeader ticket={{ code: ticket.code, title: ticket.title, type: typeKeyOf(ticket.type), status: uiStatusOf(ticket.status) }} />
        {locked ? (
          opensAfter ? (
            <p className="text-body-sm text-ink-muted">
              {dashboardCopy.board.opensAfter} {opensAfter}
            </p>
          ) : null
        ) : (
          <ProgressSteps steps={steps} hint={hint} finale={finale ? finaleView(finale, repoUrl) : null} guide={guide} card={stepCard.kind === "hint" ? null : <StepCard view={stepCard} />} />
        )}
        <Criteria
          description={ticket.description}
          criteria={criteriaRows(ticket.criteria, report)}
          summary={summary}
          notice={notice}
          logsHref={logsHref}
          repoUrl={repoUrl}
        />
        {ticket.pr_number !== null ? (
          <>
            <PrBlock
              number={ticket.pr_number}
              href={repoUrl ? `${repoUrl}/pull/${ticket.pr_number}` : null}
              branch={ticket.pr_branch ?? ticket.branch ?? ticket.branchName}
              tests={testsStateOf(ticket)}
              testsHard={isHardBlock(report)}
              merged={ticket.status === "done"}
            />
            {/* Review of Ana: no block at all until there is something to show (RL-06, RL-09). */}
            {review ? <ReviewSection state={review.state} earlier={review.earlier} now={now} blockText={notice?.hard ? notice.text : null} /> : null}
          </>
        ) : null}
      </div>
      {/* A locked ticket is read-only: no AI tip or commands. The chat with Kai is shown only when the server has an AI key (`chat` is passed). */}
      {locked ? null : (
        <aside className="flex w-full flex-col gap-4 lg:sticky lg:top-20 lg:w-80 lg:shrink-0 lg:self-start">
          {ticket.aiTip ? <AiTip text={ticket.aiTip} repoUrl={repoUrl} /> : null}
          <Commands commands={commands} codespaceHref={repoUrl} startOver={startOver} />
          {chat ? <KaiChat ticketRunId={ticket.id} initial={chat} closed={ticket.status === "done"} /> : null}
        </aside>
      )}
    </div>
  )
}
