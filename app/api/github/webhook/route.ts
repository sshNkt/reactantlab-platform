// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { handleWebhook } from "@/lib/github/events"
import { createSupabaseEventStore } from "@/lib/github/event-store"

export async function POST(request: Request): Promise<Response> {
  return handleWebhook(request, {
    secret: process.env.GITHUB_WEBHOOK_SECRET?.trim(),
    store: () => createSupabaseEventStore(),
  })
}
