import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { isRunCounted } from "./counted"
import type { TicketStore } from "./store"
import { WORKING_STATUSES, type SprintRunCtx, type TicketRun, type TicketStatus } from "./types"

const UNIQUE_VIOLATION = "23505"
// Values inside .or(...) are double-quoted: PostgREST reserved characters (":" "," "(" ")" ".") need it,
// https://docs.postgrest.org/en/stable/references/api/tables_views.html#reserved-characters
const MAX_ATTEMPT_RETRIES = 4

type Db = ReturnType<typeof createAdminClient>

const RUN_COLUMNS = "id, user_id, sprint_id, repo, repo_id, current_day, completed_at, sprints!inner(position, projects!inner(ticket_prefix))"
type SprintJoin = { position: number; projects: { ticket_prefix: string } | { ticket_prefix: string }[] }
type RunRow = {
  id: string
  user_id: string
  sprint_id: string
  repo: string | null
  repo_id: number | string | null
  current_day: number
  completed_at: string | null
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
  }
}

const TICKET_RUN_COLUMNS =
  "id, user_id, sprint_run_id, ticket_id, status, pr_number, head_sha, pr_branch, merged_head_sha, merged_pr_number, branch, read_at, branch_pushed_at, pushed_at, attempts, last_run_id, last_run_attempt, started_at, merged_at, tests_result, tickets!inner(code, position)"
type TicketRunRow = Omit<TicketRun, "code" | "position" | "last_run_id"> & {
  last_run_id: number | string | null
  tickets: { code: string; position: number } | { code: string; position: number }[]
}

function toTicketRun(row: TicketRunRow): TicketRun {
  const { tickets, last_run_id, ...rest } = row
  const t = Array.isArray(tickets) ? tickets[0] : tickets
  return { ...rest, code: t.code, position: t.position, last_run_id: last_run_id === null ? null : Number(last_run_id) }
}

function fail(what: string, error: { message: string }): never {
  throw new Error(`${what}: ${error.message}`)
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
      const { error } = await db.from("ticket_runs").update({ branch }).eq("id", id)
      if (error) fail("ticket_runs branch", error)
    },
    async recordPush(id, at) {
      const { error } = await db.from("ticket_runs").update({ pushed_at: at }).eq("id", id).or(`pushed_at.is.null,pushed_at.lt."${at}"`)
      if (error) fail("ticket_runs push", error)
    },
    async markInProgress(id) {
      const { error } = await db.from("ticket_runs").update({ status: "in_progress" }).eq("id", id).eq("status", "open")
      if (error) fail("ticket_runs status", error)
    },
    async linkPr(id, pr, headSha, mode = "keep", prBranch = null) {
      // A new PR (keep / newer) makes the remembered merged one history: its report is no longer the one shown.
      // force (late close by the merged PR itself) leaves it; markDone clears it.
      let update = db
        .from("ticket_runs")
        .update(
          mode === "force"
            ? { pr_number: pr, head_sha: headSha, pr_branch: prBranch }
            : { pr_number: pr, head_sha: headSha, pr_branch: prBranch, merged_head_sha: null, merged_pr_number: null },
        )
        .eq("id", id)
        .in("status", [...WORKING_STATUSES])
      // keep: no other PR. newer: no PR, or an older one (lower number) - the condition is part of the statement, so two
      // parallel `opened` events cannot let the older PR overwrite the newer one. force: any.
      if (mode === "keep") update = update.or(`pr_number.is.null,pr_number.eq."${pr}"`)
      else if (mode === "newer") update = update.or(`pr_number.is.null,pr_number.lte."${pr}"`)
      const { data, error } = await update.select("id")
      return changed(data, error, "ticket_runs link")
    },
    async demoteFromReview(id) {
      const { error } = await db.from("ticket_runs").update({ status: "in_progress" }).eq("id", id).eq("status", "in_review")
      if (error) fail("ticket_runs status", error)
    },
    async unlinkPr(id, pr) {
      const { data, error } = await db
        .from("ticket_runs")
        .update({ pr_number: null, head_sha: null, pr_branch: null, status: "in_progress" })
        .eq("id", id)
        .eq("pr_number", pr)
        .neq("status", "done")
        .select("id")
      return changed(data, error, "ticket_runs unlink")
    },
    async markMergedUnpassed(id, pr, headSha) {
      const { data, error } = await db
        .from("ticket_runs")
        .update({ pr_number: null, head_sha: null, pr_branch: null, status: "in_progress", merged_head_sha: headSha, merged_pr_number: pr })
        .eq("id", id)
        .eq("pr_number", pr)
        .neq("status", "done")
        // never replace the record of a newer merged PR with an older one
        .or(`merged_pr_number.is.null,merged_pr_number.lte."${pr}"`)
        .select("id")
      return changed(data, error, "ticket_runs merged unpassed")
    },
    async applyTestRun(id, input) {
      // attempts + 1 cannot be written as an increment through PostgREST: compare-and-set on the value that was read.
      for (let i = 0; i < MAX_ATTEMPT_RETRIES; i++) {
        const { data: row, error } = await db.from("ticket_runs").select("attempts, head_sha, status, last_run_id, last_run_attempt").eq("id", id).maybeSingle()
        if (error) fail("ticket_runs select", error)
        if (!row || row.head_sha !== input.headSha || !WORKING_STATUSES.includes(row.status as TicketStatus)) return "stale"
        const last = { id: row.last_run_id === null ? null : Number(row.last_run_id), attempt: row.last_run_attempt as number | null }
        if (isRunCounted(last, { id: input.runId, attempt: input.attempt })) return "duplicate"
        // Compare-and-set on everything that was read: attempts, and the last counted run (a blocked run does not change
        // attempts, so without the last_run_* check an older run could overwrite a newer last_run_id).
        let update = db
          .from("ticket_runs")
          .update({
            tests_result: input.result,
            attempts: (row.attempts as number) + (input.countAttempt === false ? 0 : 1),
            last_run_id: input.runId,
            last_run_attempt: input.attempt,
            status: input.nextStatus,
          })
          .eq("id", id)
          .eq("attempts", row.attempts)
          .eq("head_sha", input.headSha)
          .in("status", [...WORKING_STATUSES])
        update = row.last_run_id === null ? update.is("last_run_id", null) : update.eq("last_run_id", row.last_run_id)
        update = row.last_run_attempt === null ? update.is("last_run_attempt", null) : update.eq("last_run_attempt", row.last_run_attempt)
        const { data, error: updateError } = await update.select("id")
        if (changed(data, updateError, "ticket_runs test run")) return "applied"
      }
      throw new Error("ticket_runs test run: too much contention")
    },

    async markDone(id, mergedAt) {
      const { data, error } = await db.from("ticket_runs").update({ status: "done", merged_at: mergedAt, merged_head_sha: null, merged_pr_number: null }).eq("id", id).neq("status", "done").select("id")
      return changed(data, error, "ticket_runs done")
    },
    async openTicket(id, at) {
      const { data, error } = await db.from("ticket_runs").update({ status: "open", started_at: at }).eq("id", id).eq("status", "locked").select("id")
      return changed(data, error, "ticket_runs open")
    },
    async raiseDay(sprintRunId, day) {
      const { error } = await db.from("sprint_runs").update({ current_day: day }).eq("id", sprintRunId).lt("current_day", day)
      if (error) fail("sprint_runs day", error)
    },
    async completeSprint(sprintRunId, at) {
      const { data, error } = await db.from("sprint_runs").update({ completed_at: at }).eq("id", sprintRunId).is("completed_at", null).select("id")
      return changed(data, error, "sprint_runs complete")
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
    async addActivity(a) {
      const { error } = await db.from("activity").insert(a)
      if (!error) return true
      if (error.code === UNIQUE_VIOLATION) return false
      return fail("activity insert", error)
    },
  }
}
