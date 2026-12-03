import "server-only"
import { getInstallationClient, getOrg } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createAdminClient } from "@/lib/supabase/admin"
import { createClient } from "@/lib/supabase/server"
import type { DeleteDeps } from "./delete-account"
import { createSupabaseDeletionStore } from "./store"
import { sweepDeletions } from "./sweep"

/** Deps of the app: admin client, installation client (through the rate pause), the session sign-out of the request (when there is one). */
export function createDeleteDeps(opts: { withSession: boolean; canUnarchive?: () => boolean; hasTime?: () => boolean } = { withSession: false }): DeleteDeps {
  return {
    store: createSupabaseDeletionStore(createAdminClient()),
    getGh: () => getInstallationClient(),
    org: getOrg(),
    pause: serverRatePause(),
    canUnarchive: opts.canUnarchive,
    hasTime: opts.hasTime,
    signOut: opts.withSession
      ? async () => {
          // https://supabase.com/docs/reference/javascript/auth-signout ; the auth user is gone, so the server call may fail: local scope clears the cookies.
          const supabase = await createClient()
          await supabase.auth.signOut({ scope: "local" })
        }
      : undefined,
  }
}

/** The cron part: finish deletions, blank orphan payloads. */
export function runDeletionSweep(): ReturnType<typeof sweepDeletions> {
  const pause = serverRatePause()
  return sweepDeletions({
    store: createSupabaseDeletionStore(createAdminClient()),
    isPaused: () => pause.isPaused(),
    deleteDeps: (canUnarchive, hasTime) => createDeleteDeps({ withSession: false, canUnarchive, hasTime }),
  })
}
