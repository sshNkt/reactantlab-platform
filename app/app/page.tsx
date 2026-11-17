import { dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadRun } from "@/lib/projects/load-run"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { mockEvents, mockSprint, mockTickets } from "@/lib/mock"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { ActivityFeed } from "@/components/dashboard/home/activity-feed"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { ProjectCard } from "@/components/dashboard/home/project-card"

export default async function HomePage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  const joined = run?.invite_status === "accepted"
  return (
    <div className="flex max-w-ticket flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.home}</PageTitle>
      <NextStepCard accessStatus={session.accessStatus} run={run} />
      {/* Sprint card and feed are mock data until sprint progress and events are real. */}
      {joined && run ? (
        <ProjectCard sprint={mockSprint} tickets={mockTickets} repo={run.repo} repoUrl={repoUrlOf(run)} />
      ) : null}
      <ActivityFeed events={joined ? mockEvents(session.login) : []} />
    </div>
  )
}

