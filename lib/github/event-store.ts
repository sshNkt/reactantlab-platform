import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import type { EventStore } from "./events"

const UNIQUE_VIOLATION = "23505"

export function createSupabaseEventStore(db = createAdminClient()): EventStore {
  return {
    async insertEvent(e) {
      const { error } = await db.from("github_events").insert({
        delivery_id: e.delivery_id,
        event: e.event,
        action: e.action,
        repo: e.repo,
        payload: e.payload,
      })
      if (!error) return { duplicate: false }
      if (error.code !== UNIQUE_VIOLATION) throw new Error(`github_events insert: ${error.message}`)
      const { data, error: selectError } = await db
        .from("github_events")
        .select("processed_at")
        .eq("delivery_id", e.delivery_id)
        .maybeSingle()
      if (selectError) throw new Error(`github_events select: ${selectError.message}`)
      return { duplicate: true, processed: Boolean(data?.processed_at) }
    },
    async markProcessed(deliveryId) {
      const { error } = await db
        .from("github_events")
        .update({ processed_at: new Date().toISOString() })
        .eq("delivery_id", deliveryId)
      if (error) throw new Error(`github_events update: ${error.message}`)
    },
    async findRunsByRepoId(repoId) {
      const { data, error } = await db.from("sprint_runs").select("id, user_id").eq("repo_id", repoId)
      if (error) throw new Error(`sprint_runs select: ${error.message}`)
      return data ?? []
    },
    async getGithubId(userId) {
      const { data, error } = await db.from("users").select("github_id").eq("id", userId).maybeSingle()
      if (error) throw new Error(`users select: ${error.message}`)
      return data ? Number(data.github_id) : null
    },
    async markInviteAccepted(userId, repoId) {
      const { error } = await db
        .from("sprint_runs")
        .update({ invite_status: "accepted" })
        .eq("user_id", userId)
        .eq("repo_id", repoId)
      if (error) throw new Error(`sprint_runs update: ${error.message}`)
    },
  }
}
