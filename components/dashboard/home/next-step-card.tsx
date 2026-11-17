import { appCopy, dashboardCopy } from "@/lib/copy"
import { pickNextStep, type NextStepKey, type RunStage } from "@/lib/dashboard/next-step"
import type { RunView } from "@/lib/projects/start-project"
import { repoUrlOf } from "@/lib/projects/load-run"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { ResendInviteButton } from "@/app/app/resend-invite-button"
import { StartProjectButton } from "@/app/app/start-project-button"

const { nextStep } = dashboardCopy

type Props = { accessStatus: string; run: RunView | null; stage?: RunStage }

type View = { lines: ReadonlyArray<string>; action: React.ReactNode }

function view(key: NextStepKey, repoUrl: string | null): View {
  switch (key) {
    case "waiting":
      return { lines: [nextStep.waiting], action: null }
    case "start":
      return { lines: [nextStep.startIntro, nextStep.startSprint], action: <StartProjectButton /> }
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
    case "open-ticket":
      return { lines: [nextStep.continueTicket], action: <LinkButton href="/app/ticket">{nextStep.openTicket}</LinkButton> }
    case "see-results":
      return { lines: [nextStep.testsFailed], action: <LinkButton href="/app/ticket">{nextStep.seeResults}</LinkButton> }
    case "merge":
      return {
        lines: [nextStep.approved],
        // Mock PR number until the PR is real.
        action: repoUrl ? (
          <LinkButton href={`${repoUrl}/pull/3`} external>
            {nextStep.mergeOnGithub}
          </LinkButton>
        ) : null,
      }
    case "retro":
      return { lines: [nextStep.sprintDone], action: <LinkButton href="/app/retro">{nextStep.openRetro}</LinkButton> }
    case "done":
      return {
        lines: [nextStep.allDone],
        action: repoUrl ? (
          <LinkButton href={repoUrl} external>
            {nextStep.viewWork}
          </LinkButton>
        ) : null,
      }
  }
}

/** Home "Next step" block: always at most one button. States 1-4 use real data, 5-10 the mock stage. */
export function NextStepCard({ accessStatus, run, stage }: Props) {
  const key = pickNextStep({ accessStatus, inviteStatus: run?.invite_status ?? null, stage })
  const { lines, action } = view(key, repoUrlOf(run))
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
