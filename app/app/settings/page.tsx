import { getDashboardSession } from "@/lib/dashboard/session"
import { loadSprintView } from "@/lib/dashboard/load-sprint"
import { hasTicketInWork } from "@/lib/dashboard/start-over"
import { errorLine } from "@/lib/tickets/errors"
import { loadRun } from "@/lib/projects/load-run"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { SettingsScreen } from "@/components/dashboard/settings/settings-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function SettingsPage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  const inWork = await hasTicketInWork(session.userId, loadSprintView).catch((error: unknown) => {
    // A failed read must not take the page down: the reset line then shows the "no ticket in work" text.
    console.error(errorLine("settings: ticket load failed", error))
    return false
  })
  return <SettingsScreen session={session} run={run} repoUrl={repoUrlOf(run)} ticketInWork={inWork} />
}
