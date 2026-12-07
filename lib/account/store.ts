import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { DeletionStore } from "./delete-account"

/** Lease and wait before the cron takes over a deletion that did not finish. */
export const CRON_MIN_AGE_MINUTES = 10

/** Deletion state on top of the admin client (server only). https://supabase.com/docs/reference/javascript/auth-admin-deleteuser */
export function createSupabaseDeletionStore(db = createAdminClient()): DeletionStore & {
  listPending(limit: number, leaseSeconds: number, opts: { onlyWithoutRepos: boolean }): Promise<string[]>
  redactOrphans(limit: number): Promise<number>
  redactExpired(olderThanDays: number, limit: number): Promise<number>
} {
  return {
    async getUser(userId) {
      const { data, error } = await db
        .from("users")
        .select("id, github_id, github_login, deletion_started_at, deletion_needs_owner_at")
        .eq("id", userId)
        .maybeSingle()
      if (error) throw new DbError("users select", error.message, error.code)
      return data ? { ...data, github_id: Number(data.github_id) } : null
    },
    async markStarted(userId) {
      const { error } = await db
        .from("users")
        .update({ deletion_started_at: new Date().toISOString() })
        .eq("id", userId)
        .is("deletion_started_at", null)
      if (error) throw new DbError("users update", error.message, error.code)
    },
    async claim(userId, leaseSeconds) {
      const { data, error } = await db.rpc("users_claim_deletion", { p_user_id: userId, p_lease_seconds: leaseSeconds })
      if (error) throw new DbError("users_claim_deletion", error.message, error.code)
      return typeof data === "string" ? data : null
    },
    async release(userId, token, leaseSeconds) {
      const { error } = await db.rpc("users_release_deletion", { p_user_id: userId, p_claimed_at: token, p_lease_seconds: leaseSeconds })
      if (error) throw new DbError("users_release_deletion", error.message, error.code)
    },
    async markNeedsOwner(userId) {
      const { data, error } = await db
        .from("users")
        .update({ deletion_needs_owner_at: new Date().toISOString() })
        .eq("id", userId)
        .is("deletion_needs_owner_at", null)
        .select("id")
      if (error) throw new DbError("users update", error.message, error.code)
      return (data?.length ?? 0) > 0
    },
    async listRuns(userId) {
      const { data, error } = await db.from("sprint_runs").select("repo, repo_id, created_at").eq("user_id", userId)
      if (error) throw new DbError("sprint_runs select", error.message, error.code)
      return (data ?? []).map((r) => ({ repo: r.repo as string | null, repo_id: r.repo_id === null ? null : Number(r.repo_id), created_at: r.created_at as string }))
    },
    async templateRepos() {
      const { data, error } = await db.from("projects").select("template_repo")
      if (error) throw new DbError("projects select", error.message, error.code)
      return (data ?? []).map((p) => p.template_repo as string).filter(Boolean)
    },
    async redactEvents(repoIds) {
      if (repoIds.length === 0) return
      const { error } = await db.from("github_events").update({ payload: {}, repo: null }).in("repo_id", repoIds)
      if (error) throw new DbError("github_events update", error.message, error.code)
    },
    async deleteAuthUser(userId) {
      // Cascades to public.users and everything under it. "User not found" means it is already gone.
      const { error } = await db.auth.admin.deleteUser(userId)
      if (!error) return "deleted"
      if (error.status === 404 || error.code === "user_not_found") return "not_found"
      throw new DbError("auth deleteUser", error.message, error.code)
    },
    async deleteUserRow(userId) {
      const { error } = await db.from("users").delete().eq("id", userId)
      if (error) throw new DbError("users delete", error.message, error.code)
    },
    async listPending(limit, leaseSeconds, opts) {
      const before = new Date(Date.now() - CRON_MIN_AGE_MINUTES * 60_000).toISOString()
      const leaseEnd = new Date(Date.now() - leaseSeconds * 1000).toISOString()
      const { data, error } = await db
        .from("users")
        .select("id")
        .not("deletion_started_at", "is", null)
        .lt("deletion_started_at", before)
        .is("deletion_needs_owner_at", null)
        .or(`deletion_claimed_at.is.null,deletion_claimed_at.lt.${leaseEnd}`)
        .order("deletion_claimed_at", { ascending: true, nullsFirst: true })
        .limit(opts.onlyWithoutRepos ? limit * 10 : limit)
      if (error) throw new DbError("users select", error.message, error.code)
      const ids = (data ?? []).map((u) => u.id as string)
      if (!opts.onlyWithoutRepos) return ids
      const out: string[] = []
      for (const id of ids) {
        const { data: runs, error: runError } = await db.from("sprint_runs").select("id").eq("user_id", id).not("repo", "is", null).limit(1)
        if (runError) throw new DbError("sprint_runs select", runError.message, runError.code)
        if ((runs ?? []).length === 0) out.push(id)
        if (out.length >= limit) break
      }
      return out
    },
    async redactOrphans(limit) {
      const { data, error } = await db.rpc("github_events_redact_orphans", { p_limit: limit })
      if (error) throw new DbError("github_events_redact_orphans", error.message, error.code)
      return Number(data) || 0
    },
    async redactExpired(olderThanDays, limit) {
      const { data, error } = await db.rpc("github_events_redact_expired", { p_older_than_days: olderThanDays, p_limit: limit })
      if (error) throw new DbError("github_events_redact_expired", error.message, error.code)
      return Number(data) || 0
    },
  }
}
