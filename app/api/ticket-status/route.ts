import { connection } from "next/server"
import { getLiveSessionUserId } from "@/lib/account/gate"
import { handleTicketStatus } from "@/lib/dashboard/ticket-status-handler"
import { createTicketStatusStore } from "@/lib/dashboard/ticket-status-store"

// RL-31: read-only status of one ticket for the polling of the ticket page. No reconcile, no writes; answers are `no-store`.
// With cacheComponents a GET handler is dynamic once it reads the request (cookies), so no `dynamic` segment option.
// https://nextjs.org/docs/app/getting-started/route-handlers
export async function GET(request: Request): Promise<Response> {
  // Request time first: the store reads env (SUPABASE_SECRET_KEY), which must not happen during prerender at build.
  await connection()
  return handleTicketStatus(request, {
    // RL-16: a user with the deletion mark gets 401 like an anonymous one.
    getUserId: () => getLiveSessionUserId(),
    store: createTicketStatusStore(),
  })
}
