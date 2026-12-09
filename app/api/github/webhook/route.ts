// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { after } from "next/server"
import { handleWebhook } from "@/lib/github/events"
import { createSupabaseEventStore } from "@/lib/github/event-store"
import { getInstallationClient } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { createReviewRecorder, createReviewWorkerDeps } from "@/lib/reviews/deps"
import { runReview } from "@/lib/reviews/worker"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { createIncidentDeps } from "@/lib/incidents/server"

// Must stay below the claim lease (CLAIM_TIMEOUT_SECONDS = 300): a function cannot outlive its own claim.
// `after` (workflow_run handling, then the review worker of RL-09: a Sonnet call of up to 62 s plus GitHub calls) runs inside this limit too:
// https://nextjs.org/docs/app/api-reference/functions/after#duration
// https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config/maxDuration
export const maxDuration = 120

export async function POST(request: Request): Promise<Response> {
  // Pending reviews created while this delivery is handled; started only after the delivery is marked processed.
  const pendingReviews: string[] = []
  const pause = serverRatePause()
  return handleWebhook(request, {
    secret: process.env.GITHUB_WEBHOOK_SECRET?.trim(),
    store: () => createSupabaseEventStore(),
    // workflow_run: answer GitHub at once, handle after the response.
    defer: (task) => after(task),
    tickets: () => ({
      store: createSupabaseTicketStore(),
      // The installation client is created on first use: events that need no GitHub call do not mint a token.
      gh: createGradeGithub(() => getInstallationClient()),
      kai: createKaiDeps(() => getInstallationClient()),
      ...createRl10Deps(),
      reviews: createReviewRecorder((id) => pendingReviews.push(id)),
      pause,
      // RL-17: incidents (workflows that are not grade.yml) are recorded and the owner is told; no GitHub call.
      incidents: createIncidentDeps(),
    }),
    // Nested `after` is allowed (https://nextjs.org/docs/app/api-reference/functions/after). The worker never throws; the cron drain is the safety net.
    afterProcessed: () => {
      const ids = pendingReviews.splice(0)
      if (ids.length > 0) after(() => Promise.all(ids.map((id) => runReview(id, createReviewWorkerDeps(() => getInstallationClient(), pause)))).then(() => undefined))
    },
  })
}
