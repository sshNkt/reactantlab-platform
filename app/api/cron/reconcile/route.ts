// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { after } from "next/server"
import { runDeletionSweep } from "@/lib/account/server"
import { handleCron } from "@/lib/tickets/cron"
import { reconcileAll } from "@/lib/tickets/reconcile-all"
import { getInstallationClient } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { drainPendingReviews } from "@/lib/reviews/drain"
import { createReviewRecorder, createReviewWorkerDeps } from "@/lib/reviews/deps"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

// The answer is 202 at once; the sweep runs in `after`, inside this limit too: https://nextjs.org/docs/app/api-reference/functions/after#duration
// The deletion sweep of RL-16 (DELETION_SWEEP_BUDGET_MS = 30 s, up to 5 users) comes first, then the sweep budget (SWEEP_BUDGET_MS = 45 s), then one
// pending review (RL-09: a Sonnet call of up to 62 s plus GitHub calls); 30 + 45 + 62 s plus GitHub calls stays below this limit:
// https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config/maxDuration
export const maxDuration = 150

export async function POST(request: Request): Promise<Response> {
  const pause = serverRatePause()
  return handleCron(request, {
    isPaused: () => pause.isPaused(),
    // RL-16: while paused, deletions that need no GitHub and the blanking of orphan payloads still run.
    whilePaused: async () => {
      await runDeletionSweep()
    },
    secret: process.env.CRON_SECRET?.trim(),
    defer: (task) => after(task),
    sweep: async () => {
      // RL-16: unfinished account deletions first, with their own budget and user limit; a failure there never stops the sweep below.
      await runDeletionSweep().catch(() => undefined)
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
      await drainPendingReviews(createReviewWorkerDeps(async () => client, pause))
      return counts
    },
  })
}
