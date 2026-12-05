import type { Row } from "./fake-supabase"
import type { World } from "./two-users-world"

/**
 * RL-51: MINIMAL MODELS of the SQL transition functions of the ticket loop (`ticket_*`, `sprint_settle`), for the tests of the webhook and
 * the reconcile on the real store (lib/tickets/supabase-store.ts) over the fake database.
 *
 * THESE MODELS DO NOT PROVE THE SQL SIDE. They are not a copy of the functions: each changes only the ONE row it is given by id (a ticket run
 * or a sprint run) and returns the answer shape the store reads. Whether the real SQL function checks anything else (the owner, the state, the
 * order of snapshots) is proved by the SQL smoke tests and by RL-52, never here. What these tests do prove is what the application code hands
 * to the functions (which ids, which arguments) and which rows it reads before that.
 *
 * Every call is recorded in `w.rpcCalls` (name, arguments).
 */
const find = (w: World, table: string, id: unknown): Row | undefined => w.fake.tables[table]?.find((r) => r.id === id)

export function registerTicketRpcs(w: World): void {
  const on = (name: string, model: (args: Record<string, unknown>) => unknown) =>
    w.fake.onRpc(name, (args) => {
      w.rpcCalls.push({ name, args })
      return model(args)
    })

  on("ticket_record_branch_head", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row) return { changed: false, stale: false }
    const obs = { ...((row.branch_obs as Record<string, unknown>) ?? {}), [String(a.p_branch)]: { sha: a.p_sha, at: a.p_observed_at } }
    row.branch_obs = obs
    return { changed: true, stale: false }
  })

  on("ticket_link_pr", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row) return { linked: false, previous_pr: null, head_changed: false, reason: "not_found" }
    const previous = (row.pr_number as number | null) ?? null
    const headChanged = row.head_sha !== null && row.head_sha !== a.p_head_sha
    if (row.status === "in_review" && (headChanged || previous !== a.p_pr)) row.status = "in_progress"
    if (row.status === "open") row.status = "in_progress"
    Object.assign(row, { pr_number: a.p_pr, head_sha: a.p_head_sha, pr_branch: a.p_pr_branch })
    return { linked: true, previous_pr: previous, head_changed: headChanged }
  })

  on("ticket_unlink_pr", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row || row.pr_number !== a.p_pr || row.status === "done") return { unlinked: false }
    Object.assign(row, { pr_number: null, head_sha: null, pr_branch: null, status: "in_progress" })
    return { unlinked: true }
  })

  on("ticket_apply_run", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row) return { outcome: "stale" }
    const noReport = (a.p_result as { error_kind?: string; block_reason?: string | null }).error_kind === "no_report" && !(a.p_result as { block_reason?: string | null }).block_reason
    // A run without a report has its own position (no_report_run_*), the others move last_run_*.
    const position = noReport ? { no_report_run_id: a.p_run_id, no_report_run_attempt: a.p_attempt } : { last_run_id: a.p_run_id, last_run_attempt: a.p_attempt }
    Object.assign(row, { tests_result: a.p_result, status: a.p_status, ...position, attempts: Number(row.attempts ?? 0) + (a.p_block === true ? 0 : 1) })
    return { outcome: "applied" }
  })

  on("ticket_merge", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row) return { result: "not_found" }
    const result = row.tests_result as { status?: string; head_sha?: string } | null
    if (result?.status === "passed" && result.head_sha === a.p_head_sha) {
      Object.assign(row, { status: "done", merged_at: a.p_merged_at, pr_number: a.p_pr, head_sha: a.p_head_sha })
      return { result: "done" }
    }
    Object.assign(row, { pr_number: null, head_sha: null, pr_branch: null, status: "in_progress", merged_pr_number: a.p_pr, merged_head_sha: a.p_head_sha })
    return { result: "unpassed" }
  })

  on("ticket_apply_merged_run", (a) => {
    const row = find(w, "ticket_runs", a.p_ticket_run_id)
    if (!row) return { outcome: "stale" }
    Object.assign(row, { status: "done", tests_result: a.p_result, last_run_id: a.p_run_id, last_run_attempt: a.p_attempt, merged_at: a.p_merged_at, merged_head_sha: null, merged_pr_number: null })
    return { outcome: "done" }
  })

  // The next locked ticket of THIS sprint run opens when everything before it is done.
  on("sprint_settle", (a) => {
    const rows = w.fake.tables.ticket_runs.filter((r) => r.sprint_run_id === a.p_sprint_run_id)
    const ids = new Map(w.fake.tables.tickets.map((t) => [t.id, t.position as number]))
    const ordered = [...rows].sort((x, y) => (ids.get(x.ticket_id) ?? 0) - (ids.get(y.ticket_id) ?? 0))
    const next = ordered.find((r) => r.status === "locked")
    if (!next || !ordered.slice(0, ordered.indexOf(next)).every((r) => r.status === "done")) return { opened: false, completed: false }
    next.status = "open"
    return { opened: true, completed: false }
  })
}
