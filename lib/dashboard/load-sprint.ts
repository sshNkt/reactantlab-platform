import "server-only"
import { cache } from "react"
import { after } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getInstallationClient } from "@/lib/github/server"
import { serverRatePause } from "@/lib/github/rate-pause-store"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { createRl10Deps } from "@/lib/chat/hooks"
import { ensureStandupsSafe } from "@/lib/tickets/standups"
import { createKaiDeps } from "@/lib/tickets/kai-deps"
import type { TicketDeps } from "@/lib/tickets/deps"
import { DbError } from "@/lib/tickets/errors"
import { reconcile } from "@/lib/tickets/reconcile"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { SprintRunCtx, TicketRun } from "@/lib/tickets/types"
import { aiTipOf, asTestsResult, parseCriteria, type TicketCriterion } from "./criteria-view"
import { visibleActivity, type ActivityRow } from "./feed"
import { guardedReconcile } from "./reconcile-guard"
import { TICKET_CONTENT_COLUMNS } from "./ticket-columns"
import { onlyUuids } from "@/lib/uuid"

/** The screen waits for GitHub no longer than this; the reconcile itself keeps running after the response (`after`). */
export const RECONCILE_WAIT_MS = 3000

/** A ticket run with the ticket's content (the content tables have no RLS policies: read with the secret key, scoped by the user). */
export type TicketItem = TicketRun & {
  title: string
  type: string
  description: string
  criteria: TicketCriterion[]
  /** `tickets.branch_name`, e.g. slot-102-free-slots. */
  branchName: string
  /** `tickets.ai_tip`: the tip text, or null when empty. */
  aiTip: string | null
  /** Number of the PR that was merged without passing tests (the ticket is still open for work), or null. */
  mergedUnpassedPr: number | null
}

export type SprintView = { run: SprintRunCtx; tickets: TicketItem[] }

type ContentRow = {
  id: string
  title: string | null
  type: string
  description: string
  acceptance_criteria: unknown
  branch_name: string
  ai_tip: string | null
}

/** Server code only; every query is scoped by the verified session user id. */
function ticketDeps(): TicketDeps {
  return {
    store: createSupabaseTicketStore(),
    // The installation client is created on first use: a reconcile that skips GitHub mints no token.
    gh: createGradeGithub(() => getInstallationClient()),
    kai: createKaiDeps(() => getInstallationClient()),
    ...createRl10Deps(),
    // RL-25: during the pause after the GitHub rate limit the screens do not ask GitHub; they show what is stored.
    pause: serverRatePause(),
  }
}

/**
 * Reconcile with GitHub (60 s throttle inside) before the screen reads its data. Never throws and never blocks the page
 * for more than RECONCILE_WAIT_MS; a slow run is kept alive with `after` and its result shows on the next load.
 */
export async function reconcileForScreen(userId: string): Promise<void> {
  await guardedReconcile(() => reconcile(ticketDeps(), userId), after, RECONCILE_WAIT_MS)
}

/** Active run (lowest sprint position); when none is active, the last completed one. Null before the project starts. */
async function findRun(userId: string): Promise<SprintRunCtx | null> {
  const deps = ticketDeps()
  const active = await deps.store.findActiveSprintRunForUser(userId)
  if (active) return active
  const db = createAdminClient()
  const { data, error } = await db
    .from("sprint_runs")
    .select("id")
    .eq("user_id", userId)
    .not("repo_id", "is", null)
    .not("completed_at", "is", null)
  if (error) throw new DbError("sprint_runs select", error.message, error.code)
  let last: SprintRunCtx | null = null
  for (const row of data ?? []) {
    const run = await deps.store.getSprintRun(row.id as string)
    if (run && (!last || run.sprint_position > last.sprint_position)) last = run
  }
  return last
}

/**
 * The user's current sprint with its tickets. Run before this: `reconcileForScreen`. A run without ticket runs
 * (created before P6) gets them here. Throws on a database error (the error boundary shows it).
 */
export const loadSprintView = cache(async (userId: string): Promise<SprintView | null> => {
  const run = await findRun(userId)
  if (!run) return null
  const deps = ticketDeps()
  let runs = await deps.store.listTicketRuns(run.id)
  if (runs.length === 0) {
    await ensureTicketRuns(deps, run.id)
    runs = await deps.store.listTicketRuns(run.id)
  }
  const db = createAdminClient()
  const { data, error } = await db
    .from("tickets")
    .select(TICKET_CONTENT_COLUMNS)
    .eq("sprint_id", run.sprint_id)
  if (error) throw new DbError("tickets select", error.message, error.code)
  const content = new Map((data ?? []).map((row) => [(row as ContentRow).id, row as ContentRow]))
  const tickets: TicketItem[] = runs.flatMap((t) => {
    const c = content.get(t.ticket_id)
    if (!c) return []
    return [
      {
        ...t,
        tests_result: asTestsResult(t.tests_result),
        title: c.title ?? t.code,
        type: c.type,
        description: c.description,
        criteria: parseCriteria(c.acceptance_criteria),
        branchName: c.branch_name,
        aiTip: aiTipOf(c.ai_tip),
        mergedUnpassedPr: t.merged_pr_number,
      },
    ]
  })
  return { run, tickets }
})

/** Name and goal of a sprint (`sprints.title`, `sprints.goal`); the content tables have no RLS policies, so this reads with the secret key. */
export const loadSprintMeta = cache(async (sprintId: string): Promise<{ title: string; goal: string }> => {
  const { data, error } = await createAdminClient().from("sprints").select("title, goal").eq("id", sprintId).single()
  if (error) throw new DbError("sprints select", error.message, error.code)
  return { title: data.title as string, goal: data.goal as string }
})

/**
 * The user's last events, newest first. Events of deleted notes are left out in the query, before the limit, so that the feed still shows
 * a full list (`visibleActivity` is the second guard for a note that is gone).
 */
export async function loadActivity(userId: string, limit: number): Promise<ActivityRow[]> {
  const db = createAdminClient()
  const deleted = await db.from("memories").select("id").eq("user_id", userId).not("deleted_at", "is", null)
  if (deleted.error) throw new DbError("memories select", deleted.error.message, deleted.error.code)
  const ids = onlyUuids((deleted.data ?? []).map((r) => r.id as string))
  let query = db
    .from("activity")
    .select("id, kind, params, url, created_at, memory:memories(note, deleted_at)")
    .eq("user_id", userId)
  // https://postgrest.org/en/stable/references/api/tables_views.html#logical-operators (or, is, not.in): a row without a note is kept.
  if (ids.length > 0) query = query.or(`memory_id.is.null,memory_id.not.in.(${ids.join(",")})`)
  const { data, error } = await query.order("created_at", { ascending: false }).limit(limit)
  if (error) throw new DbError("activity select", error.message, error.code)
  return visibleActivity((data ?? []) as unknown as ActivityRow[])
}

/** The ticket being worked on: the first that is not done; the last one if all are done. */
export function currentTicket(tickets: ReadonlyArray<TicketItem>): TicketItem | null {
  return tickets.find((t) => t.status !== "done") ?? tickets[tickets.length - 1] ?? null
}

/**
 * Fallback for runs that opened their ticket before standups existed (and a repair after a failed write): writes the standup
 * snapshot of the tickets in work. Idempotent; never throws. Called by the screens that need it (Home, Standup).
 */
export async function ensureStandupsForRun(sprintRunId: string): Promise<void> {
  await ensureStandupsSafe(ticketDeps(), sprintRunId)
}
