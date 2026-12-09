import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import type { IncidentKind, IncidentStore, MarkedRevoked, PendingRevoke, UnsentCandidate } from "./types"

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
        .select("user_id, repo, users!inner(github_id, github_login, deletion_started_at)")
        .eq("repo_id", repoId)
        .is("users.deletion_started_at", null)
        .limit(1)
      if (error) fail("sprint_runs select", error)
      const row = (data ?? [])[0] as unknown as { user_id: string; repo: string | null; users: { github_id: unknown; github_login?: unknown } | { github_id: unknown; github_login?: unknown }[] } | undefined
      if (!row) return null
      const user = Array.isArray(row.users) ? row.users[0] : row.users
      const githubId = num(user?.github_id)
      return githubId === null
        ? unexpected("sprint_runs select")
        : { user_id: row.user_id, github_id: githubId, repo: typeof row.repo === "string" ? row.repo : null, login: typeof user?.github_login === "string" ? user.github_login : null }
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
      const { data, error } = await db.from("repo_incidents").select("id, user_id, repo_id, run_id, path, event, kind, by_student, revoked_at, notified_at").eq("id", id).maybeSingle()
      if (error) fail("repo_incidents select", error)
      if (!data) return null
      const repoId = num(data.repo_id)
      const runId = num(data.run_id)
      if (repoId === null || runId === null || !KINDS.includes(data.kind as IncidentKind)) return unexpected("repo_incidents select")
      const user = await db.from("users").select("github_login, deletion_started_at").eq("id", data.user_id).maybeSingle()
      if (user.error) fail("users select", user.error)
      // No login and no link go out for an account whose deletion was confirmed; the row stays (the cascade of the deletion erases it).
      if (!user.data || user.data.deletion_started_at !== null) return null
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
        revoked: data.revoked_at !== null && data.revoked_at !== undefined,
        notified: data.notified_at !== null && data.notified_at !== undefined,
      }
    },
    async markNotified(id) {
      const { error } = await db.from("repo_incidents").update({ notified_at: new Date().toISOString() }).eq("id", id).is("notified_at", null)
      if (error) fail("repo_incidents update", error)
    },
    async listUnsent(window, minAgeSeconds) {
      const before = new Date(Date.now() - minAgeSeconds * 1000).toISOString()
      // Filter on the embedded table (the same as findOwner): https://supabase.com/docs/reference/javascript/using-filters
      const { data, error } = await db
        .from("repo_incidents")
        .select("id, repo_id, by_student, created_at, users!inner(deletion_started_at)")
        .is("notified_at", null)
        .is("suppressed_at", null)
        .is("users.deletion_started_at", null)
        .lt("created_at", before)
        .order("created_at", { ascending: true })
        .limit(Math.max(1, Math.floor(window)))
      if (error) fail("repo_incidents select", error)
      const out: UnsentCandidate[] = []
      for (const r of data ?? []) {
        const repoId = num(r.repo_id)
        const at = Date.parse(String(r.created_at))
        if (typeof r.id !== "string" || repoId === null || !Number.isFinite(at)) return unexpected("repo_incidents select")
        out.push({ id: r.id, repo_id: repoId, by_student: r.by_student === true, created_at: at })
      }
      return out
    },
    async countRecent(repoId, byStudent, sinceMs, cap) {
      // Uses the index (repo_id, kind, created_at) for the repository part: https://supabase.com/docs/reference/javascript/using-filters
      const { data, error } = await db
        .from("repo_incidents")
        .select("kind, suppressed_at")
        .eq("repo_id", repoId)
        .eq("by_student", byStudent)
        .gte("created_at", new Date(sinceMs).toISOString())
        .limit(Math.max(1, Math.floor(cap)))
      if (error) fail("repo_incidents select", error)
      const rows = data ?? []
      return { rows: rows.length, messages: rows.filter((r) => r.kind !== "github_run" && r.suppressed_at === null).length }
    },
    async countNotified(repoId, byStudent, sinceMs, cap) {
      const { data, error } = await db
        .from("repo_incidents")
        .select("id")
        .eq("repo_id", repoId)
        .eq("by_student", byStudent)
        .neq("kind", "github_run")
        .gte("notified_at", new Date(sinceMs).toISOString())
        .limit(Math.max(1, Math.floor(cap)))
      if (error) fail("repo_incidents select", error)
      return (data ?? []).length
    },
    async isRevoked(repoId) {
      const { data, error } = await db.from("sprint_runs").select("id").eq("repo_id", repoId).not("access_revoked_at", "is", null).limit(1)
      if (error) fail("sprint_runs select", error)
      return (data ?? []).length > 0
    },
    async markRevoked(repoId, exceptId = null): Promise<MarkedRevoked> {
      const at = new Date().toISOString()
      // https://supabase.com/docs/reference/javascript/update ; only rows that are not marked yet (the first time stays).
      const runs = await db.from("sprint_runs").update({ access_revoked_at: at }).eq("repo_id", repoId).is("access_revoked_at", null)
      if (runs.error) fail("sprint_runs update", runs.error)
      // `.select()` after an update returns the rows that changed: https://supabase.com/docs/reference/javascript/update
      const rows = await db
        .from("repo_incidents")
        .update({ revoked_at: at })
        .eq("repo_id", repoId)
        .eq("by_student", true)
        .neq("kind", "github_run")
        .is("revoked_at", null)
        .select("id, notified_at, suppressed_at")
      if (rows.error) fail("repo_incidents update", rows.error)
      const changed = rows.data ?? []
      return { rows: changed.length, needsNote: changed.some((r) => r.id !== exceptId && ((r.notified_at ?? null) !== null || (r.suppressed_at ?? null) !== null)) }
    },
    async listPendingRevokes(window, sinceMs) {
      const { data, error } = await db
        .from("repo_incidents")
        .select("id, repo_id, created_at, users!inner(deletion_started_at)")
        .is("revoked_at", null)
        .eq("by_student", true)
        .neq("kind", "github_run")
        .is("users.deletion_started_at", null)
        .gte("created_at", new Date(sinceMs).toISOString())
        .order("created_at", { ascending: true })
        .limit(Math.max(1, Math.floor(window)))
      if (error) fail("repo_incidents select", error)
      const out: PendingRevoke[] = []
      for (const r of data ?? []) {
        const repoId = num(r.repo_id)
        const at = Date.parse(String(r.created_at))
        if (typeof r.id !== "string" || repoId === null || !Number.isFinite(at)) return unexpected("repo_incidents select")
        out.push({ id: r.id, repo_id: repoId, created_at: at })
      }
      return out
    },
    async suppress(id) {
      // https://supabase.com/docs/reference/javascript/update ; a row that was already told about is left as it is.
      const { error } = await db.from("repo_incidents").update({ suppressed_at: new Date().toISOString() }).eq("id", id).is("notified_at", null).is("suppressed_at", null)
      if (error) fail("repo_incidents update", error)
    },
    async redactExpired(olderThanDays, limit) {
      const { data, error } = await db.rpc("repo_incidents_redact_expired", { p_older_than_days: olderThanDays, p_limit: limit })
      if (error) fail("rpc repo_incidents_redact_expired", error)
      return typeof data === "number" ? data : unexpected("rpc repo_incidents_redact_expired")
    },
  }
}
