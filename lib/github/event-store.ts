import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import type { EventStore } from "./events"

export function createSupabaseEventStore(db = createAdminClient()): EventStore {
  return {
    async claimEvent(e, leaseSeconds) {
      const { data, error } = await db.rpc("claim_github_event", {
        p_delivery_id: e.delivery_id,
        p_event: e.event,
        p_action: e.action,
        p_repo: e.repo,
        p_payload: e.payload,
        p_lease_seconds: leaseSeconds,
      })
      if (error) throw new Error(`claim_github_event: ${error.message}`)
      const r = data as { status?: unknown; token?: unknown } | null
      if (r?.status === "claimed" && typeof r.token === "string") return { status: "claimed", token: r.token }
      if (r?.status === "processed") return { status: "processed" }
      if (r?.status === "in_progress") return { status: "in_progress" }
      throw new Error("claim_github_event: unexpected result")
    },
    async releaseClaim(deliveryId, token) {
      const { error } = await db.from("github_events").update({ claimed_at: null, claim_token: null }).eq("delivery_id", deliveryId).eq("claim_token", token).is("processed_at", null)
      if (error) throw new Error(`github_events release: ${error.message}`)
    },
    async markProcessed(deliveryId, token) {
      const { error } = await db
        .from("github_events")
        .update({ processed_at: new Date().toISOString() })
        .eq("delivery_id", deliveryId)
        .eq("claim_token", token)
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
