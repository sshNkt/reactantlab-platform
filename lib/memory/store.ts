import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { isRedRun } from "@/lib/chat/red-run"
import { DB_NOT_FOUND, DbError } from "@/lib/tickets/errors"
import { isGradeBlockReason, type GradeBlockReason } from "@/lib/tickets/types"
import type { MemoryStore } from "./ensure"
import { finalLevels } from "./rules"
import { PERSONA_NAMES, isMemoryKind, isMemoryPersona, type BlockHistory, type MemoryPersona, type StoredNote, type TicketHistory } from "./types"

type Db = ReturnType<typeof createAdminClient>

const fail = (what: string, error: { message: string; code?: string }): never => {
  throw new DbError(what, error.message, error.code)
}
const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null))

const NOTE_COLUMNS = "id, topic, kind, note, source, ticket_run_id, updated_at, deleted_at, personas!inner(name), ticket_runs(tickets(code))"

type NoteRow = {
  id: string
  topic: string
  kind: string
  note: string
  source: string
  ticket_run_id: string | null
  updated_at: string
  deleted_at: string | null
  personas: { name: string } | { name: string }[] | null
  ticket_runs: { tickets: { code: string } | { code: string }[] | null } | { tickets: { code: string } | { code: string }[] | null }[] | null
}

/** A row of `memories` as a StoredNote; a row with an unknown persona or kind is dropped. */
export function toStoredNote(row: NoteRow): StoredNote | null {
  const name = one(row.personas)?.name.toLowerCase()
  if (!isMemoryPersona(name) || !isMemoryKind(row.kind)) return null
  const code = one(one(row.ticket_runs)?.tickets ?? null)?.code ?? null
  return { id: row.id, persona: name, topic: row.topic, kind: row.kind, note: row.note, source: row.source, ticketRunId: row.ticket_run_id, ticketCode: code, updatedAt: row.updated_at, deletedAt: row.deleted_at }
}

async function personaId(db: Db, persona: MemoryPersona): Promise<string> {
  const { data, error } = await db.from("personas").select("id").eq("name", PERSONA_NAMES[persona]).limit(1).maybeSingle()
  if (error) fail("personas select", error)
  if (!data) throw new DbError("personas select", "persona missing", DB_NOT_FOUND)
  return data.id as string
}

/**
 * The latest block of each reason from `ticket_blocks` (RL-30; the facts are kept apart from `reviews`, whose `block_reason` a new grade run overwrites).
 * Only the id, the reason and the ticket run are read: no paths. https://supabase.com/docs/reference/javascript/select
 */
async function loadBlocks(db: Db, userId: string): Promise<BlockHistory[]> {
  const { data, error } = await db.from("ticket_blocks").select("id, ticket_run_id, reason").eq("user_id", userId).order("created_at", { ascending: false })
  if (error) fail("ticket_blocks select", error)
  const latest = new Map<GradeBlockReason, BlockHistory>()
  for (const row of data ?? []) {
    if (!isGradeBlockReason(row.reason) || latest.has(row.reason)) continue
    latest.set(row.reason, { blockId: row.id as string, reason: row.reason, ticketRunId: (row.ticket_run_id as string | null) ?? null })
  }
  return [...latest.values()]
}

export function createSupabaseMemoryStore(db: Db = createAdminClient()): MemoryStore {
  const personaIds = new Map<MemoryPersona, string>()
  const idOf = async (persona: MemoryPersona): Promise<string> => {
    const known = personaIds.get(persona)
    if (known) return known
    const id = await personaId(db, persona)
    personaIds.set(persona, id)
    return id
  }
  return {
    async loadHistory(userId) {
      const done = await db
        .from("ticket_runs")
        .select("id, head_sha, merged_at, tickets!inner(code, type)")
        .eq("user_id", userId)
        .eq("status", "done")
        .not("merged_at", "is", null)
      if (done.error) fail("ticket_runs select", done.error)
      const runs = done.data ?? []
      const blocks = await loadBlocks(db, userId)
      if (runs.length === 0) return { tickets: [], blocks }
      const ids = runs.map((r) => r.id as string)

      // Final review: the row at the merged head, finished by the AI (ok or reused). Explicit columns: no comment, no ids of the model call.
      const reviews = await db
        .from("reviews")
        .select("id, ticket_run_id, head_sha, rubric_scores")
        .eq("user_id", userId)
        .eq("status", "done")
        .in("ai_outcome", ["ok", "reused"])
        .in("ticket_run_id", ids)
      if (reviews.error) fail("reviews select", reviews.error)
      const activity = await db.from("activity").select("ticket_run_id, kind, params").eq("user_id", userId).in("kind", ["tests_result", "merged_unpassed"]).in("ticket_run_id", ids)
      if (activity.error) fail("activity select", activity.error)

      const redRuns = new Map<string, number>()
      const unpassed = new Set<string>()
      for (const a of activity.data ?? []) {
        const id = a.ticket_run_id as string
        if (a.kind === "merged_unpassed") unpassed.add(id)
        else {
          const p = (a.params ?? {}) as Record<string, unknown>
          if (typeof p.passed === "number" && typeof p.total === "number" && isRedRun({ passed: p.passed, total: p.total, status: typeof p.status === "string" ? p.status : null })) {
            redRuns.set(id, (redRuns.get(id) ?? 0) + 1)
          }
        }
      }
      const tickets = runs.flatMap((r): TicketHistory[] => {
        const t = one(r.tickets as { code: string; type: string } | { code: string; type: string }[])
        if (!t) return []
        const final = (reviews.data ?? []).find((v) => v.ticket_run_id === r.id && v.head_sha === r.head_sha)
        const levels = final ? finalLevels(final.rubric_scores) : null
        return [
          {
            ticketRunId: r.id as string,
            code: t.code,
            type: t.type,
            mergedAt: r.merged_at as string,
            mergedUnpassed: unpassed.has(r.id as string),
            redRuns: redRuns.get(r.id as string) ?? 0,
            review: final && levels ? { id: final.id as string, levels } : null,
          },
        ]
      })
      return { tickets, blocks }
    },

    async listAll(userId) {
      const { data, error } = await db.from("memories").select(NOTE_COLUMNS).eq("user_id", userId)
      if (error) fail("memories select", error)
      return ((data ?? []) as unknown as NoteRow[]).flatMap((r) => toStoredNote(r) ?? [])
    },

    async upsert({ userId, sprintRunId, note }) {
      // https://supabase.com/docs/reference/javascript/rpc
      const { data, error } = await db.rpc("upsert_memory", {
        p_user_id: userId,
        p_persona_id: await idOf(note.persona),
        p_topic: note.topic,
        p_kind: note.kind,
        p_note: note.note,
        p_source: note.source,
        p_ticket_run_id: note.ticketRunId,
        p_sprint_run_id: sprintRunId,
      })
      if (error) fail("upsert_memory", error)
      if (data !== "inserted" && data !== "updated" && data !== "deleted") throw new DbError("upsert_memory", "unexpected result")
      return data
    },
  }
}

/** The active (not deleted) notes of the user, newest first; reads with the secret key and filters by the user and `deleted_at is null`. */
export async function loadActiveNotes(userId: string, db: Db = createAdminClient()): Promise<StoredNote[]> {
  const { data, error } = await db.from("memories").select(NOTE_COLUMNS).eq("user_id", userId).is("deleted_at", null).order("updated_at", { ascending: false })
  if (error) fail("memories select", error)
  return ((data ?? []) as unknown as NoteRow[]).flatMap((r) => toStoredNote(r) ?? []).filter((n) => n.deletedAt === null)
}

/**
 * The user deletes one of their notes (soft delete: the key stays, so the topic is never written again). The user id comes from the
 * session, never from the request. A missing, already deleted or foreign note gives the same answer (false) and changes nothing; the
 * caller (the action) does not tell the cases apart. The boolean is for tests and logs only.
 */
export async function deleteNote(userId: string, noteId: string, db: Db = createAdminClient()): Promise<boolean> {
  const { data, error } = await db.from("memories").update({ deleted_at: new Date().toISOString() }).eq("id", noteId).eq("user_id", userId).is("deleted_at", null).select("id")
  if (error) fail("memories update", error)
  return (data?.length ?? 0) > 0
}
