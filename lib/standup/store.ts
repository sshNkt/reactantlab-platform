import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import { WORKING_STATUSES } from "@/lib/tickets/types"
import type { StandupLine } from "@/lib/dashboard/types"
import type { PendingStandup, StandupWriter } from "./ensure"
import { parseLines } from "./lines"

type Db = ReturnType<typeof createAdminClient>
const UNIQUE_VIOLATION = "23505"

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}
const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null))

/** Writes of the standup snapshot, with the secret key; callers are server code only. */
export function createSupabaseStandupWriter(db: Db = createAdminClient()): StandupWriter {
  return {
    async listPending(sprintRunId) {
      // Explicit columns: no reviewer notes.
      const { data, error } = await db
        .from("ticket_runs")
        .select("id, user_id, sprint_run_id, status, tickets!inner(code, standup_skeleton)")
        .eq("sprint_run_id", sprintRunId)
        .in("status", [...WORKING_STATUSES])
      if (error) fail("ticket_runs select", error)
      const runs = data ?? []
      if (runs.length === 0) return []
      const ids = runs.map((r) => r.id as string)
      const have = await db.from("standups").select("ticket_run_id").in("ticket_run_id", ids)
      if (have.error) fail("standups select", have.error)
      const withStandup = new Set((have.data ?? []).map((r) => r.ticket_run_id as string))
      // A standup without its feed line (the line's write failed once) is still pending: only the line is written.
      const keys = ids.map((id) => `standup_posted:${id}`)
      const lines = await db.from("activity").select("dedupe_key").in("dedupe_key", keys).eq("user_id", runs[0].user_id as string)
      if (lines.error) fail("activity select", lines.error)
      const announced = new Set((lines.data ?? []).map((r) => r.dedupe_key as string))
      const todo = runs.filter((r) => !withStandup.has(r.id as string) || !announced.has(`standup_posted:${r.id as string}`))
      if (todo.length === 0) return []
      const userId = todo[0].user_id as string
      const user = await db.from("users").select("github_login").eq("id", userId).maybeSingle()
      if (user.error) fail("users select", user.error)
      const login = typeof user.data?.github_login === "string" ? user.data.github_login : ""
      return todo.flatMap((r): PendingStandup[] => {
        const t = one(r.tickets as { code: string; standup_skeleton: unknown } | { code: string; standup_skeleton: unknown }[])
        return t
          ? [{ ticketRunId: r.id as string, userId: r.user_id as string, sprintRunId: r.sprint_run_id as string, code: t.code, skeleton: t.standup_skeleton, login, hasStandup: withStandup.has(r.id as string) }]
          : []
      })
    },
    async insert(row) {
      // https://supabase.com/docs/reference/javascript/upsert (ignoreDuplicates = on conflict do nothing)
      const { data, error } = await db
        .from("standups")
        .upsert({ user_id: row.userId, ticket_run_id: row.ticketRunId, lines: row.lines }, { onConflict: "ticket_run_id", ignoreDuplicates: true })
        .select("id")
      if (error) fail("standups insert", error)
      return (data?.length ?? 0) > 0
    },
    async addActivity(a) {
      const { error } = await db.from("activity").insert(a)
      if (!error) return true
      if (error.code === UNIQUE_VIOLATION) return false
      return fail("activity insert", error)
    },
  }
}

export type StandupRow = {
  id: string
  ticketRunId: string
  ticketCode: string
  /** `tickets.position`: the day of the sprint this ticket opens. */
  day: number
  sprint: number
  createdAt: string
  readAt: string | null
  lines: StandupLine[]
}

/** All standups of the user, newest first. */
export async function loadStandups(userId: string, db: Db = createAdminClient()): Promise<StandupRow[]> {
  const { data, error } = await db
    .from("standups")
    .select("id, ticket_run_id, lines, read_at, created_at, ticket_runs!inner(tickets!inner(code, position, sprints!inner(position)))")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
  if (error) fail("standups select", error)
  type Nest = { code: string; position: number; sprints: { position: number } | { position: number }[] }
  return (data ?? []).flatMap((r): StandupRow[] => {
    const tr = one(r.ticket_runs as { tickets: Nest | Nest[] } | { tickets: Nest | Nest[] }[])
    const t = tr ? one(tr.tickets) : null
    const sprint = t ? one(t.sprints) : null
    if (!t || !sprint) return []
    return [
      {
        id: r.id as string,
        ticketRunId: r.ticket_run_id as string,
        ticketCode: t.code,
        day: t.position,
        sprint: sprint.position,
        createdAt: r.created_at as string,
        readAt: (r.read_at as string | null) ?? null,
        lines: parseLines(r.lines),
      },
    ]
  })
}

/**
 * Opening the Standup screen: every unread standup of this user gets `read_at` once (`read_at is null` in the condition, so a
 * repeat changes nothing). True = this call set something.
 */
export async function markStandupsRead(userId: string, at: Date = new Date(), db: Db = createAdminClient()): Promise<boolean> {
  const { data, error } = await db.from("standups").update({ read_at: at.toISOString() }).eq("user_id", userId).is("read_at", null).select("id")
  if (error) fail("standups read", error)
  return (data?.length ?? 0) > 0
}
