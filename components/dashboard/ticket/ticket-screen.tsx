import type { MockTicketDetail } from "@/lib/mock"
import { dashboardCopy } from "@/lib/copy"
import { AiTip } from "./ai-tip"
import { AskKaiDialog } from "./ask-kai-dialog"
import { Commands } from "./commands"
import { Criteria } from "./criteria"
import { KaiChat } from "./kai-chat"
import { PrBlock } from "./pr-block"
import { ProgressSteps } from "./progress-steps"
import { ReviewSection } from "./review-section"
import { TicketHeader } from "./ticket-header"

/** Ticket screen: wide left column, sticky right column (AI tip, Commands, chat). One column on mobile. */
export function TicketScreen({ detail, codespaceHref }: { detail: MockTicketDetail; codespaceHref: string }) {
  const current = detail.steps.find((step) => step.state === "current" || step.state === "failed")
  const checkout = detail.commands.find((item) => item.id === "checkout")
  // Only the Branch step has a hint text so far (ТЗ).
  const hint =
    current?.key === "branch" && checkout ? { text: dashboardCopy.ticket.branchHint, command: checkout.command } : undefined
  const chat = <KaiChat chat={detail.chat} />
  return (
    <div className="flex flex-col gap-8 pb-16 lg:flex-row lg:pb-0">
      <div className="flex min-w-0 max-w-ticket flex-1 flex-col gap-6">
        <TicketHeader ticket={detail.ticket} />
        <ProgressSteps steps={detail.steps} hint={hint} />
        <Criteria
          description={detail.description}
          specLink={detail.specLink}
          criteria={detail.criteria}
          run={detail.testRun}
        />
        <PrBlock pr={detail.pr} tests={detail.ticket.tests} />
        <ReviewSection review={detail.review} earlier={detail.earlierReviews} />
      </div>
      <aside className="flex w-full flex-col gap-4 lg:sticky lg:top-20 lg:w-80 lg:shrink-0 lg:self-start">
        <AiTip text={detail.aiTip} />
        <Commands commands={detail.commands} codespaceHref={codespaceHref} />
        <div className="hidden lg:block">{chat}</div>
      </aside>
      <AskKaiDialog>{chat}</AskKaiDialog>
    </div>
  )
}
