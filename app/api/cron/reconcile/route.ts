// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { after } from "next/server"
import { runDeletionSweep } from "@/lib/account/server"
import { handleCron } from "@/lib/tickets/cron"
import { logAndContinue } from "@/lib/tickets/errors"
import { hasTimeForReviewDrain } from "@/lib/tickets/cron-budget"
import { reconcileAll } from "@/lib/tickets/reconcile-all"
import { getInstallationClient } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { drainPendingReviews } from "@/lib/reviews/drain"
import { createReviewRecorder, createReviewWorkerDeps } from "@/lib/reviews/deps"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { runIncidentSweep, runRevokeSweep } from "@/lib/incidents/server"

// The answer is 202 at once; the sweep runs in `after`, inside this limit too: https://nextjs.org/docs/app/api-reference/functions/after#duration
// The deletion sweep of RL-16 (DELETION_SWEEP_BUDGET_MS = 30 s, up to 5 users) comes first, then (not during the pause) the revoke step of RL-17
// (REVOKE_SWEEP_BUDGET_MS = 20 s, hard: no repository is started with less than 6 s left; up to 3 repositories; it asks GitHub), then the incident step of RL-17 (INCIDENT_SWEEP_BUDGET_MS = 8 s, hard: a message is not started if its 5 s timeout could pass the budget,
// so the step ends within about 8 s; up to 5 to the owner; it needs no GitHub, so it also runs during the pause), then the sweep budget (SWEEP_BUDGET_MS = 45 s), then the review
// drain (RL-09: a Sonnet call of up to 62 s plus GitHub calls per review). 30 + 45 + 62 s would not fit with the GitHub calls, so the drain starts only
// if at least REVIEW_DRAIN_MIN_LEFT_MS (75 s) of this limit is left, measured from the start of the request; otherwise the reviews wait for the next sweep:
// https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config/maxDuration
export const maxDuration = 150

export async function POST(request: Request): Promise<Response> {
  const pause = serverRatePause()
  const startedAt = Date.now()
  return handleCron(request, {
    isPaused: () => pause.isPaused(),
    // RL-16: while paused, deletions that need no GitHub, the blanking of orphan payloads and of payloads past the retention term still run.
    whilePaused: async () => {
      await runDeletionSweep().catch(logAndContinue("deletion sweep failed", "cron"))
      await runIncidentSweep()
    },
    secret: process.env.CRON_SECRET?.trim(),
    defer: (task) => after(task),
    sweep: async () => {
      // RL-16: unfinished account deletions first, with their own budget and user limit; a failure there never stops the sweep below.
      // The same log as while paused (the line was `() => undefined` before RL-17, an error was swallowed; the behaviour stays: the next step runs).
      await runDeletionSweep().catch(logAndContinue("deletion sweep failed", "cron"))
      // RL-17: access that was not taken away at once (a pause, a GitHub error) is finished first (own budget 20 s, 3 repositories; never throws),
      // then the unsent messages about workflows that are not grade.yml (they then say what happened to the access).
      await runRevokeSweep()
      await runIncidentSweep()
      // One client per sweep (not per GitHub call); the installation token lives about an hour, a sweep at most 60 s.
      const client = await getInstallationClient()
      // Reviews created by the sweep stay pending (no schedule): the drain below, and later sweeps, run them.
      const counts = await reconcileAll({
        store: createSupabaseTicketStore(),
        gh: createGradeGithub(async () => client),
        kai: createKaiDeps(async () => client),
        ...createRl10Deps(),
        reviews: createReviewRecorder(),
        pause,
      })
      if (hasTimeForReviewDrain(startedAt, Date.now(), maxDuration)) await drainPendingReviews(createReviewWorkerDeps(async () => client, pause))
      else console.info("[cron] review drain skipped: not enough time left, the next sweep takes the reviews")
      return counts
    },
  })
}
