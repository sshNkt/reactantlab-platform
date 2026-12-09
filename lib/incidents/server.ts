import "server-only"
import { createSupabaseIncidentStore } from "./store"
import { createTelegramNotifier } from "./telegram"
import { sweepIncidents, type IncidentSweepCounts } from "./incident"
import type { IncidentDeps } from "./types"

/** Deps of the app: the service-role store and the Telegram notifier (both made when the route needs them). */
export function createIncidentDeps(): IncidentDeps {
  return { store: createSupabaseIncidentStore(), notifier: createTelegramNotifier() }
}

/** The cron step of RL-17 (unsent messages, retention of paths). Never throws; needs no GitHub, so it also runs during the pause. */
export async function runIncidentSweep(): Promise<IncidentSweepCounts | null> {
  try {
    return await sweepIncidents(createIncidentDeps())
  } catch {
    // createAdminClient fails when the Supabase variables are missing; a fixed line, no detail.
    console.error("[incidents] cron step failed to start")
    return null
  }
}
