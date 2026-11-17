// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { handleWebhook } from "@/lib/github/events"
import { createSupabaseEventStore } from "@/lib/github/event-store"

// Must stay well below the claim lease (CLAIM_TIMEOUT_SECONDS = 300): a function cannot outlive its own claim.
export const maxDuration = 60

export async function POST(request: Request): Promise<Response> {
  return handleWebhook(request, {
    secret: process.env.GITHUB_WEBHOOK_SECRET?.trim(),
    store: () => createSupabaseEventStore(),
  })
}
