import { timingSafeEqual } from "node:crypto"
import type { SweepCounts } from "./reconcile-all"

/** Bearer token of an Authorization header; null if the header is missing or is not `Bearer <token>`. */
function bearerOf(header: string | null): string | null {
  const match = /^Bearer (.+)$/.exec(header ?? "")
  return match ? match[1] : null
}

/** Constant-time comparison; different lengths are refused first (timingSafeEqual throws on them). */
export function secretMatches(given: string | null, secret: string): boolean {
  if (given === null) return false
  const a = Buffer.from(given)
  const b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })

/**
 * POST /api/cron/reconcile (called by Supabase pg_cron + pg_net, see docs/ops/reconcile-schedule.md).
 * No CRON_SECRET in the environment: 503 and nothing runs. Wrong or missing Bearer: 401 without details.
 * Otherwise 202 {accepted: true} at once (pg_net cuts a request after its timeout, the sweep takes up to 45 s) and the sweep
 * runs after the response (`defer`, Next.js `after`); its counters go to the log in one line.
 */
export async function handleCron(
  request: Request,
  deps: { secret: string | undefined; sweep: () => Promise<SweepCounts>; defer: (task: () => Promise<void>) => void },
): Promise<Response> {
  if (!deps.secret) {
    console.error("[cron] CRON_SECRET is not set")
    return json(503, { error: "unavailable" })
  }
  if (!secretMatches(bearerOf(request.headers.get("authorization")), deps.secret)) return json(401, { error: "unauthorized" })
  deps.defer(async () => {
    try {
      const c = await deps.sweep()
      console.info(`[cron] sweep checked=${c.checked} reconciled=${c.reconciled} skipped=${c.skipped} failed=${c.failed}`)
    } catch (error) {
      console.error(`[cron] sweep failed: ${error instanceof Error ? error.message.split("\n")[0] : "unknown"}`)
    }
  })
  return json(202, { accepted: true })
}
