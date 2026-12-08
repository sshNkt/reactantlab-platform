import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { IncidentKind, IncidentStore } from "./types"

const KINDS: readonly IncidentKind[] = ["foreign_workflow", "github_run", "modified_grade"]
const fail = (what: string, error: { message: string; code?: unknown }): never => {
  throw new DbError(what, error.message, error.code)
}
const unexpected = (what: string): never => {
  throw new DbError(what, "unexpected result")
}
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v
  return typeof n === "number" && Number.isSafeInteger(n) ? n : null
}

/**
 * Persistence of incidents (service role, server only). Supabase calls: https://supabase.com/docs/reference/javascript/select ,
 * https://supabase.com/docs/reference/javascript/rpc , filters on an embedded table: https://supabase.com/docs/reference/javascript/using-filters
 */
export function createSupabaseIncidentStore(db = createAdminClient()): IncidentStore {
  return {
    async findOwner(repoId) {
      const { data, error } = await db
        .from("sprint_runs")
        .select("user_id, users!inner(github_id, deletion_started_at)")
        .eq("repo_id", repoId)
        .is("users.deletion_started_at", null)
        .limit(1)
      if (error) fail("sprint_runs select", error)
      const row = (data ?? [])[0] as unknown as { user_id: string; users: { github_id: unknown } | { github_id: unknown }[] } | undefined
      if (!row) return null
      const githubId = num((Array.isArray(row.users) ? row.users[0] : row.users)?.github_id)
      return githubId === null ? unexpected("sprint_runs select") : { user_id: row.user_id, github_id: githubId }
    },
    async record(i) {
      const { data, error } = await db.rpc("repo_incident_record", {
        p_user_id: i.user_id,
        p_repo_id: i.repo_id,
        p_run_id: i.run_id,
        p_path: i.path,
        p_event: i.event,
        p_kind: i.kind,
        p_by_student: i.by_student,
      })
      if (error) fail("rpc repo_incident_record", error)
      const r = data as { created?: unknown; id?: unknown; suppressed?: unknown } | null
      if (typeof r?.created !== "boolean" || typeof r.suppressed !== "boolean") return unexpected("rpc repo_incident_record")
      if (r.created && typeof r.id !== "string") return unexpected("rpc repo_incident_record")
      return { created: r.created, id: typeof r.id === "string" ? r.id : null, suppressed: r.suppressed }
    },
    async getNotifyContext(id) {
      const { data, error } = await db.from("repo_incidents").select("id, user_id, repo_id, run_id, path, event, kind, by_student").eq("id", id).maybeSingle()
      if (error) fail("repo_incidents select", error)
      if (!data) return null
      const repoId = num(data.repo_id)
      const runId = num(data.run_id)
      if (repoId === null || runId === null || !KINDS.includes(data.kind as IncidentKind)) return unexpected("repo_incidents select")
      const user = await db.from("users").select("github_login").eq("id", data.user_id).maybeSingle()
      if (user.error) fail("users select", user.error)
      if (!user.data) return null
      const run = await db.from("sprint_runs").select("repo").eq("user_id", data.user_id).eq("repo_id", repoId).not("repo", "is", null).limit(1)
      if (run.error) fail("sprint_runs select", run.error)
      return {
        id: data.id as string,
        kind: data.kind as IncidentKind,
        path: (data.path as string | null) ?? null,
        event: (data.event as string | null) ?? null,
        by_student: data.by_student === true,
        run_id: runId,
        repo_id: repoId,
        login: user.data.github_login as string,
        repo: ((run.data ?? [])[0]?.repo as string | null | undefined) ?? null,
      }
    },
    async markNotified(id) {
      const { error } = await db.from("repo_incidents").update({ notified_at: new Date().toISOString() }).eq("id", id).is("notified_at", null)
      if (error) fail("repo_incidents update", error)
    },
    async listUnsent(limit, minAgeSeconds) {
      const before = new Date(Date.now() - minAgeSeconds * 1000).toISOString()
      const { data, error } = await db
        .from("repo_incidents")
        .select("id")
        .is("notified_at", null)
        .is("suppressed_at", null)
        .lt("created_at", before)
        .order("created_at", { ascending: true })
        .limit(Math.max(1, Math.floor(limit)))
      if (error) fail("repo_incidents select", error)
      return (data ?? []).map((r) => r.id as string)
    },
    async redactExpired(olderThanDays, limit) {
      const { data, error } = await db.rpc("repo_incidents_redact_expired", { p_older_than_days: olderThanDays, p_limit: limit })
      if (error) fail("rpc repo_incidents_redact_expired", error)
      return typeof data === "number" ? data : unexpected("rpc repo_incidents_redact_expired")
    },
  }
}
