import { appCopy, dashboardCopy } from "@/lib/copy"
import { pickNextStep, type NextStep, type NextStepInput } from "@/lib/dashboard/next-step"
import type { RunView } from "@/lib/projects/start-project"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { ResendInviteButton } from "@/app/app/resend-invite-button"
import { StartProjectButton } from "@/app/app/start-project-button"
import { sprintEndView } from "@/components/dashboard/shared/sprint-end-view"
import { linkClass } from "@/components/dashboard/shared/inline-text"
import { WelcomeDialog } from "@/components/dashboard/home/welcome-dialog"

const { nextStep } = dashboardCopy

/** `telegramUrl`: the validated address of the beta group (already checked on the server); null/absent = not set. */
/** `userId`: keys the "welcome shown" mark in the browser; without it the welcome dialog is not offered. */
type Props = { accessStatus: string; run: RunView | null; progress?: NextStepInput["progress"]; telegramUrl?: string | null; userId?: string | null }

type View = { lines: ReadonlyArray<string>; action: React.ReactNode }

const ticketLink = (code: string, label: string) => <LinkButton href={`/app/ticket?ticket=${code}`}>{label}</LinkButton>

function view(step: NextStep, repoUrl: string | null, telegramUrl: string | null, userId: string | null): View {
  switch (step.key) {
    case "waiting":
      if (!telegramUrl) return { lines: [nextStep.waiting], action: null }
      return {
        lines: [nextStep.waitingWithGroup],
        action: (
          <a href={telegramUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {nextStep.joinTelegram}
          </a>
        ),
      }
    case "start":
      return {
        lines: [nextStep.startIntro, nextStep.startSprint],
        action: userId ? (
          <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
            <StartProjectButton />
            <div className="flex h-8 items-center">
              <WelcomeDialog userId={userId} />
            </div>
          </div>
        ) : (
          <StartProjectButton />
        ),
      }
    case "accept-invite":
      return {
        lines: [appCopy.inviteHint],
        action: repoUrl ? (
          <LinkButton href={`${repoUrl}/invitations`} external>
            {appCopy.inviteLink}
          </LinkButton>
        ) : null,
      }
    case "resend-invite":
      return { lines: [appCopy.resendHint], action: <ResendInviteButton /> }
    case "standup":
      return { lines: [nextStep.standup], action: <LinkButton href="/app/standup">{nextStep.joinStandup}</LinkButton> }
    case "tests-running":
      return { lines: [nextStep.testsRunning(step.code)], action: ticketLink(step.code, nextStep.openTicket) }
    case "tests-passed":
      return { lines: [nextStep.testsPassed(step.code)], action: ticketLink(step.code, nextStep.openTicket) }
    case "approved":
      return {
        lines: [nextStep.approved(step.code)],
        action:
          repoUrl && step.pr !== null ? (
            <LinkButton href={`${repoUrl}/pull/${step.pr}`} external>
              {nextStep.mergeOnGithub}
            </LinkButton>
          ) : (
            ticketLink(step.code, nextStep.openTicket)
          ),
      }
    case "review-gave-up":
      return { lines: [nextStep.reviewGaveUp], action: ticketLink(step.code, nextStep.openTicket) }
    case "tests-error":
      return { lines: [nextStep.testsDidntRun(step.code)], action: ticketLink(step.code, nextStep.seeResults) }
    case "tests-blocked":
      return { lines: [step.reason === "diff_outside_ticket" ? nextStep.testsBlocked.diff_outside_ticket(step.code) : nextStep.testsBlocked[step.reason]], action: ticketLink(step.code, nextStep.seeResults) }
    case "open-ticket":
      return {
        lines: [nextStep.continueTicket(step.code)],
        action: <LinkButton href={`/app/ticket?ticket=${step.code}`}>{nextStep.openTicket}</LinkButton>,
      }
    case "see-results":
      return {
        lines: [nextStep.testsFailed(step.failed, step.total)],
        action: <LinkButton href={`/app/ticket?ticket=${step.code}`}>{nextStep.seeResults}</LinkButton>,
      }
    case "retro":
    case "done": {
      const { line, action } = sprintEndView(step, repoUrl)
      return { lines: [line], action }
    }
    case "none":
      return { lines: [], action: null }
  }
}

/** Home "Next step" block: always at most one button. State 8 (approved, not merged) links to the PR on GitHub. */
export function NextStepCard({ accessStatus, run, progress, telegramUrl = null, userId = null }: Props) {
  const step = pickNextStep({ accessStatus, inviteStatus: run?.invite_status ?? null, progress })
  const { lines, action } = view(step, repoUrlOf(run), telegramUrl, userId)
  return (
    <section aria-labelledby="next-step-title" className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4">
      <h2 id="next-step-title" className="text-h3 text-ink">
        {nextStep.title}
      </h2>
      <div className="flex flex-col gap-1">
        {lines.map((line, index) => (
          <p key={line} className={index === 0 ? "text-body text-ink" : "text-body-sm text-ink-muted"}>
            {line}
          </p>
        ))}
      </div>
      {action ? <div>{action}</div> : null}
    </section>
  )
}
