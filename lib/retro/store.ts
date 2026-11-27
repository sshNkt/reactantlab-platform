import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { FeedbackStore } from "./feedback"
import { parseStartNextOutcome, type StartNextOutcome } from "./start-sprint"

type Db = ReturnType<typeof createAdminClient>

/** Writes go through the secret key; callers are server actions. */
export function createSupabaseRetroStore(db: Db = createAdminClient()): FeedbackStore & {
  startNext(userId: string): Promise<StartNextOutcome>
} {
  return {
    async getRun(sprintRunId) {
      const { data, error } = await db.from("sprint_runs").select("user_id, completed_at").eq("id", sprintRunId).maybeSingle()
      if (error) throw new DbError("sprint_runs select", error.message, error.code)
      return data ? { user_id: data.user_id as string, completed_at: data.completed_at as string | null } : null
    },
    async insertFeedback(row) {
      // https://supabase.com/docs/reference/javascript/upsert: ignoreDuplicates keeps the first answer for the run.
      const { error } = await db.from("retro_feedback").upsert(row, { onConflict: "sprint_run_id", ignoreDuplicates: true })
      if (error) throw new DbError("retro_feedback insert", error.message, error.code)
    },
    async startNext(userId) {
      // https://supabase.com/docs/reference/javascript/rpc
      const { data, error } = await db.rpc("start_next_sprint", { p_user_id: userId })
      if (error) throw new DbError("rpc start_next_sprint", error.message, error.code)
      return parseStartNextOutcome(data)
    },
  }
}
