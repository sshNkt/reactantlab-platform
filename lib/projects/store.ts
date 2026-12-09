import "server-only"
import { DbError } from "@/lib/tickets/errors"
import { createAdminClient } from "@/lib/supabase/admin"
import type { InviteStatus, RunRecord, RunView, StartStore } from "./start-project"

const PROJECT_NAME = "Slotly"
const FIRST_SPRINT = 1
const UNIQUE_VIOLATION = "23505"
const RUN_COLUMNS = "id, repo, repo_id, invite_status, invited_at, invite_checked_at"

type RunRow = {
  id: string
  repo: string | null
  repo_id: number | string | null
  invite_status: InviteStatus
  invited_at: string | null
  invite_checked_at: string | null
}

function toRecord(row: RunRow): RunRecord {
  // bigint comes back as a number from PostgREST (GitHub ids stay far below 2^53).
  return {
    id: row.id,
    repo: row.repo,
    repo_id: row.repo_id === null ? null : Number(row.repo_id),
    invite_status: row.invite_status,
    invited_at: row.invited_at,
    invite_checked_at: row.invite_checked_at,
  }
}

/** Writes go through the secret key only; callers are server code. */
export function createSupabaseStartStore(db = createAdminClient()): StartStore {
  const findRun: StartStore["findRun"] = async (userId, sprintId) => {
    const { data, error } = await db
      .from("sprint_runs")
      .select(RUN_COLUMNS)
      .eq("user_id", userId)
      .eq("sprint_id", sprintId)
      .maybeSingle()
    if (error) throw new DbError("sprint_runs select", error.message, error.code)
    return data ? toRecord(data as RunRow) : null
  }

  return {
    async getUser(userId) {
      const { data, error } = await db
        .from("users")
        .select("github_login, access_status, github_id, deletion_started_at")
        .eq("id", userId)
        .maybeSingle()
      if (error) throw new DbError("users select", error.message, error.code)
      return data ? { ...data, github_id: Number(data.github_id) } : null
    },
    async getSprint() {
      const { data, error } = await db
        .from("sprints")
        .select("id, projects!inner(name, template_repo)")
        .eq("position", FIRST_SPRINT)
        .eq("projects.name", PROJECT_NAME)
        .maybeSingle()
      if (error) throw new DbError("sprints select", error.message, error.code)
      if (!data) return null
      const project = data.projects as unknown as { name: string; template_repo: string }
      return { id: data.id, projectName: project.name, templateRepo: project.template_repo }
    },
    findRun,
    async hasRevokedAccess(userId) {
      // https://supabase.com/docs/reference/javascript/is : a mark on any sprint run of the user (the repository is shared by both sprints).
      const { data, error } = await db.from("sprint_runs").select("id").eq("user_id", userId).not("access_revoked_at", "is", null).limit(1)
      if (error) throw new DbError("sprint_runs select", error.message, error.code)
      return (data ?? []).length > 0
    },
    async reserveRun(row) {
      const { data, error } = await db
        .from("sprint_runs")
        .insert({ ...row, invite_status: "pending" })
        .select(RUN_COLUMNS)
        .single()
      if (!error) return { run: toRecord(data as RunRow) }
      if (error.code !== UNIQUE_VIOLATION) throw new DbError("sprint_runs insert", error.message, error.code)
      // Either this user's parallel start won (unique user_id + sprint_id) or the owner trigger refused the name.
      const existing = await findRun(row.user_id, row.sprint_id)
      return existing ? { run: existing } : { conflict: true }
    },
    async completeRun(userId, runId, data) {
      const { data: row, error } = await db
        .from("sprint_runs")
        .update({ repo_id: data.repo_id, invite_status: data.invite_status, invited_at: data.invited_at })
        .eq("id", runId)
        .eq("user_id", userId)
        .select(RUN_COLUMNS)
        .single()
      if (error) throw new DbError("sprint_runs update", error.message, error.code)
      return toRecord(row as RunRow) as RunView
    },
    async setInviteStatus(userId, repoId, status, opts) {
      const { error } = await db
        .from("sprint_runs")
        .update({ invite_status: status, ...(opts?.invitedAt ? { invited_at: opts.invitedAt } : {}) })
        .eq("user_id", userId)
        .eq("repo_id", repoId)
      if (error) throw new DbError("sprint_runs update", error.message, error.code)
    },
    async touchInviteChecked(userId, repoId, at) {
      const { error } = await db
        .from("sprint_runs")
        .update({ invite_checked_at: at })
        .eq("user_id", userId)
        .eq("repo_id", repoId)
      if (error) throw new DbError("sprint_runs update", error.message, error.code)
    },
  }
}
