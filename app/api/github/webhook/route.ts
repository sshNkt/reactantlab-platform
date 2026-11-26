// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { after } from "next/server"
import { handleWebhook } from "@/lib/github/events"
import { createSupabaseEventStore } from "@/lib/github/event-store"
import { getInstallationClient } from "@/lib/github/server"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"

// Must stay well below the claim lease (CLAIM_TIMEOUT_SECONDS = 300): a function cannot outlive its own claim.
// `after` (workflow_run handling) runs inside this limit too: https://nextjs.org/docs/app/api-reference/functions/after#duration
export const maxDuration = 60

export async function POST(request: Request): Promise<Response> {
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
    }),
  })
}
