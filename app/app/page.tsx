import { dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { feedEvents, FEED_LIMIT } from "@/lib/dashboard/feed"
import { currentTicket, ensureStandupsForRun, loadActivity, loadSprintMeta, loadSprintView, reconcileForScreen } from "@/lib/dashboard/load-sprint"
import { currentReport, testsStateOf, uiStatusOf } from "@/lib/dashboard/ticket-view"
import type { SprintProgress } from "@/lib/dashboard/next-step"
import { hasUnreadStandup } from "@/lib/standup/view"
import { loadStandups } from "@/lib/standup/store"
import { loadRun } from "@/lib/projects/load-run"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { ActivityFeed } from "@/components/dashboard/home/activity-feed"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { ProjectCard } from "@/components/dashboard/home/project-card"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function HomePage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  const joined = run?.invite_status === "accepted"
  if (joined) await reconcileForScreen(session.userId)
  const view = joined ? await loadSprintView(session.userId) : null
  // Fallback for runs from before standups; before the feed is read, so that the new line shows at once.
  if (view && view.run.completed_at === null) await ensureStandupsForRun(view.run.id)
  const activity = await loadActivity(session.userId, FEED_LIMIT * 2)
  const standups = view ? await loadStandups(session.userId) : []

  const meta = view ? await loadSprintMeta(view.run.sprint_id) : null

  let progress: SprintProgress | null = null
  if (view) {
    const current = currentTicket(view.tickets)
    const report = current ? currentReport(current) : null
    progress = {
      sprintPosition: view.run.sprint_position,
      sprintDone: view.run.completed_at !== null,
      ticket: current
        ? {
            code: current.code,
            tests: testsStateOf(current),
            passed: report?.passed ?? 0,
            total: report?.total ?? 0,
            blocked: report?.block_reason != null,
            // No review exists until RL-09; the condition becomes "a reviews row / review_result for the current head".
            hasReview: false,
            standupUnread: hasUnreadStandup(standups, current.code),
          }
        : null,
    }
  }

  return (
    <div className="flex max-w-ticket flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.home}</PageTitle>
      <NextStepCard accessStatus={session.accessStatus} run={run} progress={progress} />
      {view && run && meta ? (
        <ProjectCard
          sprint={{ position: view.run.sprint_position, title: meta.title, goal: meta.goal, day: view.run.current_day }}
          tickets={view.tickets.map((t) => ({ code: t.code, status: uiStatusOf(t.status) }))}
          repo={run.repo}
          repoUrl={repoUrlOf(run)}
        />
      ) : null}
      <ActivityFeed events={feedEvents(activity)} now={new Date()} />
    </div>
  )
}
