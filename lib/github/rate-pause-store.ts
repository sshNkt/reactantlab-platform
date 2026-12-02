import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import { createRatePause, type PauseStore, type RatePause } from "./rate-pause"

const asDate = (what: string, data: unknown): Date | null => {
  if (data === null) return null
  const at = typeof data === "string" ? new Date(data) : null
  if (at === null || Number.isNaN(at.getTime())) throw new DbError(what, "unexpected result")
  return at
}

/** `github_rate_pause_get` / `github_rate_pause_set` (https://supabase.com/docs/reference/javascript/rpc); the time is the database's. */
export function createSupabasePauseStore(db: ReturnType<typeof createAdminClient> = createAdminClient()): PauseStore {
  return {
    async pausedUntil() {
      const { data, error } = await db.rpc("github_rate_pause_get")
      if (error) throw new DbError("rpc github_rate_pause_get", error.message, error.code)
      return asDate("rpc github_rate_pause_get", data)
    },
    async extend(seconds) {
      const { data, error } = await db.rpc("github_rate_pause_set", { p_seconds: seconds === null ? null : Math.max(1, Math.ceil(seconds)) })
      if (error) throw new DbError("rpc github_rate_pause_set", error.message, error.code)
      return asDate("rpc github_rate_pause_set", data)
    },
  }
}

/** The pause of this deployment. The admin client is created when the pause is first used. */
export function serverRatePause(): RatePause {
  return createRatePause(createSupabasePauseStore())
}
