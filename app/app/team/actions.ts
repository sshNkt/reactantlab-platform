"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { deleteNote } from "@/lib/memory/store"
import { errorLine } from "@/lib/tickets/errors"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Delete one memory note. The user comes from the session, never from the request; the id is checked as a uuid. A note that does not
 * exist, is already deleted or is someone else's gives the same answer (ok) and changes nothing. Only a bad input, no session or a
 * failure is an error (the note comes back in the list).
 * https://nextjs.org/docs/app/getting-started/mutating-data
 */
export async function deleteMemoryNoteAction(id: unknown): Promise<{ ok: boolean }> {
  if (typeof id !== "string" || !UUID.test(id)) return { ok: false }
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false }
  try {
    await deleteNote(user.id, id)
  } catch (error) {
    console.error(errorLine("delete memory note failed", error, "memory"))
    return { ok: false }
  }
  revalidatePath("/app/team")
  revalidatePath("/app")
  return { ok: true }
}
