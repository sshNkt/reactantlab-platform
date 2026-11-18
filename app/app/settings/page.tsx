import { getDashboardSession } from "@/lib/dashboard/session"
import { loadRun } from "@/lib/projects/load-run"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { SettingsScreen } from "@/components/dashboard/settings/settings-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function SettingsPage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  return <SettingsScreen session={session} run={run} repoUrl={repoUrlOf(run)} />
}
