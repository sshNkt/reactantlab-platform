import { getDashboardSession } from "@/lib/dashboard/session"
import { loadRun, repoUrlOf } from "@/lib/projects/load-run"
import { SettingsScreen } from "@/components/dashboard/settings/settings-screen"

export default async function SettingsPage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  return <SettingsScreen session={session} run={run} repoUrl={repoUrlOf(run)} />
}
