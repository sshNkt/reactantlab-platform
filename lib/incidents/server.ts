import "server-only"
import { createSupabaseDeletionStore } from "@/lib/account/store"
import { getInstallationClient, getOrg } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createAdminClient } from "@/lib/supabase/admin"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import { isOurApp } from "@/lib/tickets/kai-author"
import { createAccessRevoker } from "./access"
import { createGradeFileGithub } from "./github"
import { sweepIncidents, type IncidentSweepCounts } from "./incident"
import { sweepRevokes, type RevokeSweepCounts } from "./revoke"
import { createSupabaseIncidentStore } from "./store"
import { createTelegramNotifier } from "./telegram"
import type { IncidentDeps } from "./types"

/**
 * Deps of the app: the service-role store, the Telegram notifier, taking access away, the reads for grade.yml, the pause after the GitHub
 * rate limit and the bot user of our App. The installation client is made at the first GitHub call (events that need none mint no token).
 */
export function createIncidentDeps(): IncidentDeps {
  const db = createAdminClient()
  const getClient = () => getInstallationClient()
  const kai = createKaiDeps(getClient)
  return {
    store: createSupabaseIncidentStore(db),
    notifier: createTelegramNotifier(),
    access: createAccessRevoker(getClient, getOrg, () => createSupabaseDeletionStore(db).templateRepos()),
    github: createGradeFileGithub(getClient),
    pause: serverRatePause(),
    isOurBot: (actor) => isOurApp({ kai }, actor),
  }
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

/** The cron step of RL-17 (PR 2): finishes the revokes that were deferred or failed. Not run during the pause. Never throws. */
export async function runRevokeSweep(): Promise<RevokeSweepCounts | null> {
  try {
    return await sweepRevokes(createIncidentDeps())
  } catch {
    console.error("[incidents] revoke step failed to start")
    return null
  }
}
