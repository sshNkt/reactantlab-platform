import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "./errors"

/** Same shape as `tickets.code`; anything else is rejected before it reaches a query. */
export const TICKET_CODE = /^[A-Z]{2,10}-\d{1,6}$/
export const isTicketCode = (value: unknown): value is string => typeof value === "string" && TICKET_CODE.test(value)

/**
 * Step Read: records `read_at` once, for the user's own ticket run that is not locked. One conditional update
 * (`read_at is null`), so a repeated call changes nothing. Returns true if this call set it.
 * https://supabase.com/docs/reference/javascript/update
 */
export async function recordRead(userId: string, code: string, at: Date = new Date()): Promise<boolean> {
  if (!isTicketCode(code)) return false
  const db = createAdminClient()
  const { data: ticket, error } = await db.from("tickets").select("id").eq("code", code).maybeSingle()
  if (error) throw new DbError("tickets select", error.message, error.code)
  if (!ticket) return false
  const { data, error: updateError } = await db
    .from("ticket_runs")
    .update({ read_at: at.toISOString() })
    .eq("user_id", userId)
    .eq("ticket_id", ticket.id)
    .is("read_at", null)
    .neq("status", "locked")
    .select("id")
  if (updateError) throw new DbError("ticket_runs read", updateError.message, updateError.code)
  return (data?.length ?? 0) > 0
}
