import Link from "next/link"
import { CircleCheck, Clock } from "lucide-react"
import { signOut } from "@/app/auth/actions"
import { ResendInviteButton } from "@/app/app/resend-invite-button"
import { Button, buttonVariants } from "@/components/ui/button"
import { appCopy, dashboardCopy } from "@/lib/copy"
import type { DashboardSession } from "@/lib/dashboard/session"
import type { RunView } from "@/lib/projects/start-project"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { START_OVER_ID } from "@/lib/dashboard/start-over-id"
import { UserAvatar } from "@/components/dashboard/shared/user-avatar"
import { InviteBadge } from "./invite-badge"

const { settings } = dashboardCopy

type Props = { session: DashboardSession; run: RunView | null; repoUrl: string | null; ticketInWork: boolean }

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4">
      <h2 id={id} className="text-h3 text-ink">
        {title}
      </h2>
      {children}
    </section>
  )
}

function AccessStatus({ status }: { status: string }) {
  const isActive = status === "active"
  const Icon = isActive ? CircleCheck : Clock
  return (
    <p className={`flex items-center gap-1 font-mono text-mono-sm ${isActive ? "text-success" : "text-warning"}`}>
      <Icon aria-hidden="true" strokeWidth={1.5} className="size-4" />
      {status}
    </p>
  )
}

export function SettingsScreen({ session, run, repoUrl, ticketInWork }: Props) {
  return (
    <div className="flex max-w-prose flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.settings}</PageTitle>

      <Section id="account-title" title={settings.account}>
        <div className="flex items-center gap-3">
          <UserAvatar login={session.login} url={session.avatarUrl} />
          <AccessStatus status={session.accessStatus} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3">
          <dt className="text-caption text-ink-muted">{settings.githubLogin}</dt>
          <dd className="min-w-0 truncate font-mono text-mono-sm text-ink">{session.login}</dd>
          {session.email ? (
            <>
              <dt className="text-caption text-ink-muted">{settings.email}</dt>
              <dd className="min-w-0 truncate font-mono text-mono-sm text-ink">{session.email}</dd>
            </>
          ) : null}
        </dl>
      </Section>

      <Section id="repository-title" title={settings.repository}>
        {run ? (
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3">
            <dt className="text-caption text-ink-muted">{appCopy.repoLabel}</dt>
            <dd className="min-w-0 truncate font-mono text-mono-sm text-ink">
              {repoUrl ? (
                <a
                  href={repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-sm text-primary underline-offset-4 hover:underline"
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
        ) : null}
        {run?.invite_status === "expired" ? (
          <div className="flex flex-col gap-2">
            <p className="text-body-sm text-ink-muted">{appCopy.resendHint}</p>
            <ResendInviteButton />
          </div>
        ) : null}
        {/* RL-15: the reset instruction lives in the Commands panel of the ticket in work. */}
        {ticketInWork ? (
          <div>
            <Link href={`/app/ticket#${START_OVER_ID}`} className={buttonVariants({ variant: "secondary" })}>
              {settings.startOver}
            </Link>
          </div>
        ) : (
          <p className="text-body-sm text-ink-muted">{settings.startOverNone}</p>
        )}
      </Section>

      <Section id="delete-title" title={settings.deleteAccount}>
        <p className="text-body-sm text-ink-muted">{settings.deleteExplainer}</p>
        <label className="flex flex-col gap-1">
          <span className="text-body-sm text-ink">{settings.deleteConfirm}</span>
          <input
            type="text"
            disabled
            className="h-8 w-full rounded-sm border border-border-control bg-surface-raised px-3 font-mono text-mono-sm text-ink disabled:opacity-50"
          />
        </label>
        <div className="flex flex-col gap-2">
          <Button type="button" variant="secondary" disabled>
            {settings.deleteAccount}
          </Button>
          <p className="text-body-sm text-ink-muted">{settings.deleteUnavailable}</p>
        </div>
      </Section>

      <form action={signOut}>
        <Button type="submit" variant="secondary">
          {dashboardCopy.nav.signOut}
        </Button>
      </form>
    </div>
  )
}
