import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DEFAULT_OUTSIDE_LIMIT } from "./blocks"
import { headsOf, isStaleObservation, parseBranchObs } from "./branch-obs"
import { DbError } from "./errors"
import type { TicketStore } from "./store"
import type { ApplyTestRunOutcome, LinkRefusal, MergeTicketOutcome, MergedRunOutcome, SprintRunCtx, TicketRun } from "./types"

const UNIQUE_VIOLATION = "23505"
// Values inside .or(...) are double-quoted: PostgREST reserved characters (":" "," "(" ")" ".") need it,
// https://docs.postgrest.org/en/stable/references/api/tables_views.html#reserved-characters

type Db = ReturnType<typeof createAdminClient>

const RUN_COLUMNS = "id, user_id, sprint_id, repo, repo_id, current_day, completed_at, created_at, access_revoked_at, sprints!inner(position, projects!inner(ticket_prefix))"
type SprintJoin = { position: number; projects: { ticket_prefix: string } | { ticket_prefix: string }[] }
type RunRow = {
  id: string
  user_id: string
  sprint_id: string
  repo: string | null
  repo_id: number | string | null
  current_day: number
  completed_at: string | null
  created_at: string
  access_revoked_at: string | null
  sprints: SprintJoin | SprintJoin[]
}

function toRun(row: RunRow): SprintRunCtx {
  const sprint = Array.isArray(row.sprints) ? row.sprints[0] : row.sprints
  const project = Array.isArray(sprint?.projects) ? sprint.projects[0] : sprint?.projects
  const prefix = project?.ticket_prefix
  if (typeof prefix !== "string" || prefix === "") fail("sprint_runs select", { message: "missing projects.ticket_prefix" })
  return {
    id: row.id,
    user_id: row.user_id,
    sprint_id: row.sprint_id,
    sprint_position: sprint.position,
    repo: row.repo,
    // bigint comes back as a number from PostgREST (GitHub ids stay far below 2^53).
    repo_id: row.repo_id === null ? null : Number(row.repo_id),
    ticket_prefix: prefix,
    current_day: row.current_day,
    completed_at: row.completed_at,
    created_at: row.created_at,
    access_revoked_at: row.access_revoked_at ?? null,
  }
}

const TICKET_RUN_COLUMNS =
  "id, user_id, sprint_run_id, ticket_id, status, pr_number, head_sha, pr_branch, merged_head_sha, merged_pr_number, branch, read_at, branch_pushed_at, pushed_at, branch_obs, attempts, last_run_id, last_run_attempt, no_report_run_id, no_report_run_attempt, started_at, merged_at, tests_result, tickets!inner(code, position, type, branch_name, scope_paths, outside_limit)"
type TicketJoin = { code: string; position: number; type: string; branch_name: string; scope_paths?: string[] | null; outside_limit?: number | null }
type TicketRunRow = Omit<TicketRun, "code" | "position" | "type" | "branch_name" | "scope_paths" | "outside_limit" | "last_run_id" | "no_report_run_id" | "branch_obs" | "branch_heads"> & {
  branch_obs: unknown
  last_run_id: number | string | null
  no_report_run_id: number | string | null
  tickets: TicketJoin | TicketJoin[]
}

function toTicketRun(row: TicketRunRow): TicketRun {
  const { tickets, last_run_id, no_report_run_id, branch_obs, ...rest } = row
  const t = Array.isArray(tickets) ? tickets[0] : tickets
  const obs = parseBranchObs(branch_obs)
  return {
    ...rest,
    branch_obs: obs,
    branch_heads: headsOf(obs),
    code: t.code,
    position: t.position,
    type: t.type,
    branch_name: t.branch_name,
    scope_paths: t.scope_paths ?? null,
    outside_limit: t.outside_limit ?? DEFAULT_OUTSIDE_LIMIT,
    last_run_id: last_run_id === null ? null : Number(last_run_id),
    no_report_run_id: no_report_run_id === null ? null : Number(no_report_run_id),
  }
}

function fail(what: string, error: { message: string; code?: string }): never {
  throw new DbError(what, error.message, error.code)
}

/** All writes go through the secret key; callers are server code (webhook, server actions, screens). */
export function createSupabaseTicketStore(db: Db = createAdminClient()): TicketStore {
  async function pickActive(rows: RunRow[]): Promise<SprintRunCtx | null> {
    const active = rows.map(toRun).sort((a, b) => a.sprint_position - b.sprint_position)
    return active[0] ?? null
  }

  /** Update with a precondition; true if a row matched. */
  const changed = (data: unknown[] | null, error: { message: string } | null, what: string): boolean => {
    if (error) fail(what, error)
    return (data?.length ?? 0) > 0
  }

  /** Calls a transition function (https://supabase.com/docs/reference/javascript/rpc); every one returns a jsonb object. */
  async function rpc(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { data, error } = await db.rpc(name, args)
    if (error) fail(`rpc ${name}`, error)
    if (typeof data !== "object" || data === null || Array.isArray(data)) fail(`rpc ${name}`, { message: "unexpected result" })
    return data as Record<string, unknown>
  }
  const oneOf = <T extends string>(name: string, value: unknown, allowed: readonly T[]): T => {
    if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T
    return fail(`rpc ${name}`, { message: "unexpected outcome" })
  }

  /** `revision` comes with a same-time conflict and only then: a non-negative integer (bigint arrives as a JSON number). */
  const conflictRevision = (name: string, reason: string | null, value: unknown): number | null => {
    if (reason !== "same_time_conflict") return value === undefined ? null : fail(`rpc ${name}`, { message: "unexpected outcome" })
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fail(`rpc ${name}`, { message: "unexpected outcome" })
  }

  const bool = (name: string, value: unknown): boolean => (typeof value === "boolean" ? value : fail(`rpc ${name}`, { message: "unexpected outcome" }))

  return {
    async findActiveSprintRun(repoId) {
      const { data, error } = await db.from("sprint_runs").select(RUN_COLUMNS).eq("repo_id", repoId).is("completed_at", null)
      if (error) fail("sprint_runs select", error)
      return pickActive((data ?? []) as unknown as RunRow[])
    },
    async findActiveSprintRunForUser(userId) {
      const { data, error } = await db.from("sprint_runs").select(RUN_COLUMNS).eq("user_id", userId).not("repo_id", "is", null).is("completed_at", null)
      if (error) fail("sprint_runs select", error)
      return pickActive((data ?? []) as unknown as RunRow[])
    },
    async listActiveSprintRuns(limit) {
      const { data, error } = await db
        .from("sprint_runs")
        .select(`${RUN_COLUMNS}, users!inner(deletion_started_at)`)
        .not("repo_id", "is", null)
        .is("completed_at", null)
        // RL-17: a repository whose access was taken away is archived (GitHub answers 403 there): not reconciled.
        .is("access_revoked_at", null)
        // RL-16: a user whose deletion was confirmed is not reconciled (the cron finishes the deletion instead).
        .is("users.deletion_started_at", null)
        .order("reconciled_at", { ascending: true, nullsFirst: true })
        .order("id", { ascending: true })
        .limit(Math.max(1, Math.floor(limit)))
      if (error) fail("sprint_runs select", error)
      return ((data ?? []) as unknown as RunRow[]).map(toRun)
    },
    async getSprintRun(id) {
      const { data, error } = await db.from("sprint_runs").select(RUN_COLUMNS).eq("id", id).maybeSingle()
      if (error) fail("sprint_runs select", error)
      return data ? toRun(data as unknown as RunRow) : null
    },
    async listSprintTickets(sprintId) {
      const { data, error } = await db.from("tickets").select("id, code, position").eq("sprint_id", sprintId).not("position", "is", null)
      if (error) fail("tickets select", error)
      return (data ?? []).map((t) => ({ id: t.id as string, code: t.code as string, position: t.position as number })).sort((a, b) => a.position - b.position)
    },
    async listTicketRuns(sprintRunId) {
      const { data, error } = await db.from("ticket_runs").select(TICKET_RUN_COLUMNS).eq("sprint_run_id", sprintRunId)
      if (error) fail("ticket_runs select", error)
      return ((data ?? []) as unknown as TicketRunRow[]).map(toTicketRun).sort((a, b) => a.position - b.position)
    },
    async insertTicketRuns(rows) {
      if (rows.length === 0) return
      const { error } = await db.from("ticket_runs").upsert(rows, { onConflict: "sprint_run_id,ticket_id", ignoreDuplicates: true })
      if (error) fail("ticket_runs insert", error)
    },

    async recordBranch(id, branch, at) {
      const { data, error } = await db.from("ticket_runs").update({ branch, branch_pushed_at: at }).eq("id", id).is("branch_pushed_at", null).select("id")
      return changed(data, error, "ticket_runs branch")
    },
    async setBranch(id, branch) {
      // Only when it changes: every write moves the row revision, and a push must not do that for nothing.
      const { error } = await db.from("ticket_runs").update({ branch }).eq("id", id).or(`branch.is.null,branch.neq."${branch.replace(/["\\]/g, "\\$&")}"`)
      if (error) fail("ticket_runs branch", error)
    },
    async recordBranchHead(id, branch, sha, observedAt) {
      const out = await rpc("ticket_record_branch_head", { p_ticket_run_id: id, p_branch: branch, p_sha: sha, p_observed_at: observedAt.toISOString() })
      return { changed: bool("ticket_record_branch_head", out.changed), stale: bool("ticket_record_branch_head", out.stale) }
    },
    async isBranchObservationStale(id, branch, observedAt) {
      const { data, error } = await db.from("ticket_runs").select("branch_obs").eq("id", id).maybeSingle()
      if (error) fail("ticket_runs branch_obs", error)
      return isStaleObservation(parseBranchObs(data?.branch_obs)[branch], observedAt)
    },
    async recordPush(id, at) {
      const { error } = await db.from("ticket_runs").update({ pushed_at: at }).eq("id", id).or(`pushed_at.is.null,pushed_at.lt."${at}"`)
      if (error) fail("ticket_runs push", error)
    },
    async markInProgress(id) {
      const { error } = await db.from("ticket_runs").update({ status: "in_progress" }).eq("id", id).eq("status", "open")
      if (error) fail("ticket_runs status", error)
    },
    async linkPr(id, input) {
      const out = await rpc("ticket_link_pr", {
        p_ticket_run_id: id,
        p_pr: input.pr,
        p_head_sha: input.headSha,
        p_base: input.base,
        p_pr_branch: input.prBranch,
        p_mode: input.mode ?? "keep",
        p_observed_at: input.observedAt,
        p_expected_revision: input.expectedRevision ?? null,
      })
      const previous = out.previous_pr
      if (previous !== null && typeof previous !== "number") fail("rpc ticket_link_pr", { message: "unexpected outcome" })
      const linked = bool("ticket_link_pr", out.linked)
      const reason = out.reason === undefined ? null : oneOf<LinkRefusal>("ticket_link_pr", out.reason, ["not_found", "not_working", "base", "stale", "same_time_conflict", "other_pr"])
      if (linked !== (reason === null)) fail("rpc ticket_link_pr", { message: "unexpected outcome" })
      return { linked, previous_pr: previous, head_changed: bool("ticket_link_pr", out.head_changed), reason, revision: conflictRevision("ticket_link_pr", reason, out.revision) }
    },
    async unlinkPr(id, pr, observedAt, expectedRevision) {
      const out = await rpc("ticket_unlink_pr", { p_ticket_run_id: id, p_pr: pr, p_observed_at: observedAt, p_expected_revision: expectedRevision ?? null })
      const unlinked = bool("ticket_unlink_pr", out.unlinked)
      const reason = out.reason === undefined ? null : oneOf<"stale" | "same_time_conflict">("ticket_unlink_pr", out.reason, ["stale", "same_time_conflict"])
      if (unlinked && reason !== null) fail("rpc ticket_unlink_pr", { message: "unexpected outcome" })
      return { unlinked, reason, revision: conflictRevision("ticket_unlink_pr", reason, out.revision) }
    },
    async applyTestRun(id, input) {
      const out = await rpc("ticket_apply_run", {
        p_ticket_run_id: id,
        p_pr: input.pr,
        p_head_sha: input.headSha,
        p_run_id: input.runId,
        p_attempt: input.attempt,
        p_result: input.result,
        p_status: input.nextStatus,
        p_block: input.countAttempt === false,
      })
      return oneOf<ApplyTestRunOutcome>("ticket_apply_run", out.outcome, ["applied", "duplicate", "stale"])
    },
    async mergeTicket(id, input) {
      const out = await rpc("ticket_merge", {
        p_ticket_run_id: id,
        p_pr: input.pr,
        p_head_sha: input.headSha,
        p_merged_at: input.mergedAt,
        p_repo_url: input.repoUrl,
        p_observed_at: input.observedAt,
      })
      const result = oneOf("ticket_merge", out.result, ["done", "already_done", "unpassed", "locked", "not_found", "stale"] as const)
      return (result === "locked" || result === "not_found" ? "ignored" : result) satisfies MergeTicketOutcome
    },
    async applyMergedRun(id, input) {
      const out = await rpc("ticket_apply_merged_run", {
        p_ticket_run_id: id,
        p_pr: input.pr,
        p_head_sha: input.headSha,
        p_pr_branch: input.prBranch,
        p_run_id: input.runId,
        p_attempt: input.attempt,
        p_result: input.result,
        p_merged_at: input.mergedAt,
        p_repo_url: input.repoUrl,
        p_tests_url: input.testsUrl,
      })
      return oneOf<MergedRunOutcome>("ticket_apply_merged_run", out.outcome, ["done", "stale", "duplicate"])
    },
    async settleSprint(sprintRunId) {
      const out = await rpc("sprint_settle", { p_sprint_run_id: sprintRunId })
      return { opened: bool("sprint_settle", out.opened), completed: bool("sprint_settle", out.completed) }
    },
    async claimReconcile(sprintRunId, seconds, now) {
      const before = new Date(now.getTime() - seconds * 1000).toISOString()
      const { data, error } = await db
        .from("sprint_runs")
        .update({ reconciled_at: now.toISOString() })
        .eq("id", sprintRunId)
        .or(`reconciled_at.is.null,reconciled_at.lt."${before}"`)
        .select("id")
      return changed(data, error, "sprint_runs reconcile")
    },
    async listUnpassedMerges(sprintRunId) {
      const { data, error } = await db
        .from("ticket_runs")
        .select("id, merged_head_sha, merged_pr_number")
        .eq("sprint_run_id", sprintRunId)
        .not("merged_head_sha", "is", null)
      if (error) fail("ticket_runs select", error)
      return (data ?? []).flatMap((row) =>
        typeof row.merged_head_sha === "string" && typeof row.merged_pr_number === "number"
          ? [{ ticket_run_id: row.id as string, pr: row.merged_pr_number, head_sha: row.merged_head_sha }]
          : [],
      )
    },
    async listUnpassedPrNumbers(sprintRunId) {
      const { data, error } = await db.from("activity").select("params").eq("sprint_run_id", sprintRunId).eq("kind", "merged_unpassed")
      if (error) fail("activity select", error)
      return (data ?? []).flatMap((row) => {
        const pr = (row.params as Record<string, unknown> | null)?.pr
        return typeof pr === "number" ? [pr] : []
      })
    },
    async recordBlock(b) {
      // https://supabase.com/docs/reference/javascript/upsert : unique (ticket_run_id, head_sha, reason); `ignoreDuplicates` makes it
      // INSERT ... ON CONFLICT DO NOTHING, so a repeat (reconcile, a repeated grade) is silent: no error in the Postgres log either.
      // It needs only the INSERT grant (service_role has select, insert); DO UPDATE would need UPDATE.
      const { error } = await db.from("ticket_blocks").upsert(b, { onConflict: "ticket_run_id,head_sha,reason", ignoreDuplicates: true })
      if (error) fail("ticket_blocks insert", error)
    },
    async addActivity(a) {
      const { error } = await db.from("activity").insert(a)
      if (!error) return true
      if (error.code === UNIQUE_VIOLATION) return false
      return fail("activity insert", error)
    },
  }
}
