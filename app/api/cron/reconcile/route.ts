// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { after } from "next/server"
import { handleCron } from "@/lib/tickets/cron"
import { reconcileAll } from "@/lib/tickets/reconcile-all"
import { getInstallationClient } from "@/lib/github/server"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

// The answer is 202 at once; the sweep runs in `after`, inside this limit too: https://nextjs.org/docs/app/api-reference/functions/after#duration
// The sweep budget (SWEEP_BUDGET_MS = 45 s) stays below this limit: https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config/maxDuration
export const maxDuration = 60

export async function POST(request: Request): Promise<Response> {
  return handleCron(request, {
    secret: process.env.CRON_SECRET?.trim(),
    defer: (task) => after(task),
    sweep: async () => {
      // One client per sweep (not per GitHub call); the installation token lives about an hour, a sweep at most 60 s.
      const client = await getInstallationClient()
      return reconcileAll({ store: createSupabaseTicketStore(), gh: createGradeGithub(async () => client), kai: createKaiDeps(async () => client), ...createRl10Deps() })
    },
  })
}
