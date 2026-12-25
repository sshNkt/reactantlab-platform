import { dashboardCopy } from "@/lib/copy"
import { betaTelegramUrl } from "@/lib/dashboard/beta-telegram"
import { getDashboardSession } from "@/lib/dashboard/session"
import { feedEvents, FEED_LIMIT } from "@/lib/dashboard/feed"
import { errorLine } from "@/lib/tickets/errors"
import { currentTicket, ensureStandupsForRun, loadActivity, loadSprintMeta, loadSprintView, reconcileForScreen, type TicketItem } from "@/lib/dashboard/load-sprint"
import { currentReport, testsStateOf, uiStatusOf } from "@/lib/dashboard/ticket-view"
import type { SprintProgress } from "@/lib/dashboard/next-step"
import { currentReview } from "@/lib/reviews/read"
import { homeSignals } from "@/lib/reviews/screen"
import { createSupabaseReviewStore } from "@/lib/reviews/supabase-store"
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
    const signals = current ? await reviewSignals(session.userId, current) : { approved: false, reviewGaveUp: false }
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
            blockReason: report?.block_reason ?? null,
            approved: signals.approved,
            reviewGaveUp: signals.reviewGaveUp,
            pr: current.pr_number,
            standupUnread: hasUnreadStandup(standups, current.code),
          }
        : null,
    }
  }

  return (
    <div className="flex max-w-ticket flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.home}</PageTitle>
      <NextStepCard accessStatus={session.accessStatus} run={run} progress={progress} telegramUrl={betaTelegramUrl()} userId={session.userId} />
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

/** Home must not break on the review table: on an error there is simply no approve and no gave-up line. A PR is open while it is linked and the ticket is not done. */
async function reviewSignals(userId: string, ticket: TicketItem) {
  try {
    const review = await currentReview(createSupabaseReviewStore(), userId, ticket)
    return homeSignals(review, ticket.pr_number !== null && ticket.status !== "done")
  } catch (error) {
    console.error(errorLine("review load failed", error, "reviews"))
    return { approved: false, reviewGaveUp: false }
  }
}
