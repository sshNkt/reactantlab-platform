import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { EventStore } from "./events"

export function createSupabaseEventStore(db = createAdminClient()): EventStore {
  return {
    async claimEvent(e, leaseSeconds) {
      const { data, error } = await db.rpc("claim_github_event_v2", {
        p_delivery_id: e.delivery_id,
        p_event: e.event,
        p_action: e.action,
        p_repo: e.repo,
        p_repo_id: e.repo_id,
        p_payload: e.payload,
        p_lease_seconds: leaseSeconds,
      })
      if (error) throw new DbError("claim_github_event_v2", error.message, error.code)
      const r = data as { status?: unknown; token?: unknown } | null
      if (r?.status === "claimed" && typeof r.token === "string") return { status: "claimed", token: r.token }
      if (r?.status === "processed") return { status: "processed" }
      if (r?.status === "in_progress") return { status: "in_progress" }
      throw new Error("claim_github_event_v2: unexpected result")
    },
    async releaseClaim(deliveryId, token) {
      const { error } = await db.from("github_events").update({ claimed_at: null, claim_token: null }).eq("delivery_id", deliveryId).eq("claim_token", token).is("processed_at", null)
      if (error) throw new DbError("github_events release", error.message, error.code)
    },
    async markProcessed(deliveryId, token) {
      const { data, error } = await db
        .from("github_events")
        .update({ processed_at: new Date().toISOString() })
        .eq("delivery_id", deliveryId)
        .eq("claim_token", token)
        .select("id")
      if (error) throw new DbError("github_events update", error.message, error.code)
      return (data?.length ?? 0) > 0
    },
    async hasLiveRunForRepo(repoId) {
      // https://supabase.com/docs/reference/javascript/using-filters (filter on an embedded table with !inner)
      const { data, error } = await db
        .from("sprint_runs")
        .select("id, users!inner(deletion_started_at)")
        .eq("repo_id", repoId)
        .is("users.deletion_started_at", null)
        .limit(1)
      if (error) throw new DbError("sprint_runs select", error.message, error.code)
      return (data?.length ?? 0) > 0
    },
    async findRunsByRepoId(repoId) {
      const { data, error } = await db.from("sprint_runs").select("id, user_id, sprints!inner(position)").eq("repo_id", repoId)
      if (error) throw new DbError("sprint_runs select", error.message, error.code)
      // Explicit order: the run of the lowest sprint position first (sprint 1 and 2 share the repository).
      const position = (r: { sprints: { position: number } | { position: number }[] }) => (Array.isArray(r.sprints) ? r.sprints[0] : r.sprints).position
      return [...((data ?? []) as unknown as { id: string; user_id: string; sprints: { position: number } | { position: number }[] }[])]
        .sort((a, b) => position(a) - position(b))
        .map(({ id, user_id }) => ({ id, user_id }))
    },
    async getGithubId(userId) {
      const { data, error } = await db.from("users").select("github_id").eq("id", userId).maybeSingle()
      if (error) throw new DbError("users select", error.message, error.code)
      return data ? Number(data.github_id) : null
    },
    async markInviteAccepted(userId, repoId) {
      const { error } = await db
        .from("sprint_runs")
        .update({ invite_status: "accepted" })
        .eq("user_id", userId)
        .eq("repo_id", repoId)
      if (error) throw new DbError("sprint_runs update", error.message, error.code)
    },
  }
}
