import type { MockTicketDetail } from "@/lib/mock"
import { dashboardCopy } from "@/lib/copy"
import { stepHint } from "@/lib/dashboard/step-hint"
import { criteriaRows, noticeOf } from "@/lib/dashboard/criteria-view"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { currentReport, currentStepKey, isHardBlock, stepsOf, testsStateOf, typeKeyOf, uiStatusOf } from "@/lib/dashboard/ticket-view"
import { repoUrlFromName } from "@/lib/projects/repo-url"
import { AiTip } from "./ai-tip"
import { AskKaiDialog } from "./ask-kai-dialog"
import { Commands } from "./commands"
import { Criteria } from "./criteria"
import { KaiChat } from "./kai-chat"
import { MarkRead } from "./mark-read"
import { PrBlock } from "./pr-block"
import { ProgressSteps } from "./progress-steps"
import { TicketHeader } from "./ticket-header"

type Props = {
  ticket: TicketItem
  /** Code of the previous ticket while this one is locked. */
  opensAfter: string | null
  /** `owner/name` of the user's repository. */
  repo: string | null
  /** AI tip and chat with Kai stay test data until those features are real. Ana's review is not shown until it is real (RL-06, RL-09). */
  stub: MockTicketDetail
}

/** Ticket screen: wide left column, sticky right column (AI tip, Commands, chat). One column on mobile. */
export function TicketScreen({ ticket, opensAfter, repo, stub }: Props) {
  const locked = ticket.status === "locked"
  const repoUrl = repoUrlFromName(repo)
  const report = currentReport(ticket)
  const steps = stepsOf(ticket, !locked)
  const hint = stepHint(currentStepKey(steps), ticket.branchName)

  const commands = [
    ...(repoUrl ? [{ id: "clone", command: `git clone ${repoUrl}.git` }] : []),
    { id: "checkout", command: `git checkout -b ${ticket.branchName}` },
    { id: "push", command: `git push -u origin ${ticket.branchName}` },
  ]
  // A PR merged without passing tests: the ticket is open again and has no PR until a new one is linked.
  const mergedUnpassed = ticket.mergedUnpassedPr !== null && ticket.pr_number === null && ticket.status !== "done"
  const notice = mergedUnpassed ? { text: dashboardCopy.ticket.notices.mergedUnpassed, hard: false } : noticeOf(report, ticket.code)
  const summary =
    report && !notice ? { passed: report.passed, total: report.total, completedAt: report.run.completed_at, attempt: ticket.attempts } : null
  const logsHref = report?.run.url?.startsWith("https://github.com/") ? report.run.url : null
  const chat = <KaiChat chat={stub.chat} />

  return (
    <div className="flex flex-col gap-8 pb-16 lg:flex-row lg:pb-0">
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
          <ProgressSteps steps={steps} hint={hint} />
        )}
        <Criteria
          description={ticket.description}
          criteria={criteriaRows(ticket.criteria, report)}
          summary={summary}
          notice={notice}
          logsHref={logsHref}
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
            {/* Review of Ana: no block at all until a real review exists (RL-06, RL-09). */}
          </>
        ) : null}
      </div>
      {/* A locked ticket is read-only: no AI tip, commands or chat. */}
      {locked ? null : (
        <>
          <aside className="flex w-full flex-col gap-4 lg:sticky lg:top-20 lg:w-80 lg:shrink-0 lg:self-start">
            <AiTip text={stub.aiTip} />
            <Commands commands={commands} codespaceHref={repoUrl} />
            <div className="hidden lg:block">{chat}</div>
          </aside>
          <AskKaiDialog>{chat}</AskKaiDialog>
        </>
      )}
    </div>
  )
}
