import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { FeedbackStore } from "./feedback"
import { parseStartNextOutcome, type StartNextOutcome } from "./start-sprint"

type Db = ReturnType<typeof createAdminClient>

/** Writes go through the secret key; callers are server actions. */
export function createSupabaseRetroStore(db: Db = createAdminClient()): FeedbackStore & {
  startNext(userId: string): Promise<StartNextOutcome>
  hasFeedback(userId: string): Promise<boolean>
} {
  return {
    async getRun(sprintRunId) {
      const { data, error } = await db.from("sprint_runs").select("user_id, completed_at").eq("id", sprintRunId).maybeSingle()
      if (error) throw new DbError("sprint_runs select", error.message)
      return data ? { user_id: data.user_id as string, completed_at: data.completed_at as string | null } : null
    },
    async insertFeedback(row) {
      // https://supabase.com/docs/reference/javascript/upsert: ignoreDuplicates keeps the first answer for the run.
      const { error } = await db.from("retro_feedback").upsert(row, { onConflict: "sprint_run_id", ignoreDuplicates: true })
      if (error) throw new DbError("retro_feedback insert", error.message)
    },
    async hasFeedback(userId) {
      const { data, error } = await db
        .from("sprint_runs")
        .select("id, sprints!inner(position)")
        .eq("user_id", userId)
        .not("repo_id", "is", null)
        .not("completed_at", "is", null)
      if (error) throw new DbError("sprint_runs select", error.message)
      const position = (r: { sprints: { position: number } | { position: number }[] }) => (Array.isArray(r.sprints) ? r.sprints[0] : r.sprints).position
      const rows = (data ?? []) as unknown as { id: string; sprints: { position: number } | { position: number }[] }[]
      const last = [...rows].sort((a, b) => position(b) - position(a))[0]
      if (!last) return false
      const { data: row, error: fbError } = await db.from("retro_feedback").select("id").eq("sprint_run_id", last.id).maybeSingle()
      if (fbError) throw new DbError("retro_feedback select", fbError.message)
      return row !== null
    },
    async startNext(userId) {
      // https://supabase.com/docs/reference/javascript/rpc
      const { data, error } = await db.rpc("start_next_sprint", { p_user_id: userId })
      if (error) throw new DbError("rpc start_next_sprint", error.message)
      return parseStartNextOutcome(data)
    },
  }
}
