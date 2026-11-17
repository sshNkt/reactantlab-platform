import { CircleCheck, CircleDashed, ExternalLink, TriangleAlert } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { appCopy } from "@/lib/copy"
import { cn } from "@/lib/utils"
import type { InviteStatus, RunView } from "@/lib/projects/start-project"
import { ResendInviteButton } from "./resend-invite-button"
import { StartProjectButton } from "./start-project-button"

const REPO_FULL_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

function InviteBadge({ status }: { status: InviteStatus }) {
  const view = {
    accepted: { Icon: CircleCheck, color: "text-success", label: appCopy.inviteAccepted },
    pending: { Icon: CircleDashed, color: "text-ink-muted", label: appCopy.invitePending },
    expired: { Icon: TriangleAlert, color: "text-warning", label: appCopy.inviteExpired },
  }[status]
  return (
    <span className={cn("flex items-center gap-1 font-mono text-mono-sm", view.color)}>
      <view.Icon aria-hidden="true" className="size-4" />
      {view.label}
    </span>
  )
}

export function ProjectCard({ run, canStart }: { run: RunView | null; canStart: boolean }) {
  if (!run) {
    return canStart ? (
      <section className="rounded-md border border-border bg-surface p-4">
        <StartProjectButton />
      </section>
    ) : null
  }

  const safeRepo = REPO_FULL_NAME.test(run.repo) ? run.repo : null
  const repoUrl = safeRepo ? `https://github.com/${safeRepo}` : null

  return (
    <section className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3">
        <dt className="text-caption text-ink-muted">{appCopy.repoLabel}</dt>
        <dd className="min-w-0 truncate font-mono text-mono-sm text-ink">
          {repoUrl ? (
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {run.repo}
            </a>
          ) : (
            run.repo
          )}
        </dd>
        <dt className="text-caption text-ink-muted">{appCopy.inviteLabel}</dt>
        <dd>
          <InviteBadge status={run.invite_status} />
        </dd>
      </dl>
      {run.invite_status === "pending" && repoUrl ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <p className="text-body-sm text-ink-muted">{appCopy.inviteHint}</p>
          <a
            href={`${repoUrl}/invitations`}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants(), "self-start")}
          >
            {appCopy.inviteLink}
            <ExternalLink aria-hidden="true" />
          </a>
        </div>
      ) : null}
      {run.invite_status === "expired" ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <p className="text-body-sm text-ink-muted">{appCopy.resendHint}</p>
          <ResendInviteButton />
        </div>
      ) : null}
    </section>
  )
}
