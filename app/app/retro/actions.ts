"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createSupabaseMemoryStore } from "@/lib/memory/store"
import { ensureWorkOnNext } from "@/lib/retro/work-on-next"
import { createSupabaseStandupWriter } from "@/lib/standup/store"
import { errorLine } from "@/lib/tickets/errors"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { saveRetroFeedback } from "@/lib/retro/feedback"
import { createSupabaseRetroStore } from "@/lib/retro/store"
import { startNextSprint } from "@/lib/retro/start-sprint"

export type RetroActionState = { status: "idle" } | { status: "error" } | { status: "done" }

async function sessionUserId(): Promise<string | null> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user?.id ?? null
}

/**
 * Retro form: Send (`intent=send`) or Skip (`intent=skip`). The user comes from the session; the run id from the form is checked
 * (the run is theirs and finished) and every answer is validated on the server. A repeat keeps the first answer.
 * https://nextjs.org/docs/app/getting-started/mutating-data (Server Actions, forms)
 */
export async function retroFeedbackAction(_prev: RetroActionState, formData: FormData): Promise<RetroActionState> {
  const userId = await sessionUserId()
  if (!userId) return { status: "error" }
  try {
    const result = await saveRetroFeedback(createSupabaseRetroStore(), userId, {
      intent: formData.get("intent"),
      sprintRunId: formData.get("sprintRunId"),
      useful: formData.get("useful"),
      stuck: formData.get("stuck"),
      aiShare: formData.get("aiShare"),
      learned: formData.get("learned"),
    })
    if (result.status === "invalid" || result.status === "forbidden") return { status: "error" }
  } catch (error) {
    console.error(errorLine("retro feedback failed", error, "app"))
    return { status: "error" }
  }
  revalidatePath("/app/retro")
  return { status: "done" }
}

/** "Start Sprint 2": the next sprint run in the same repository, its tickets, then Home. Safe to repeat (double click). */
export async function startNextSprintAction(): Promise<RetroActionState> {
  const userId = await sessionUserId()
  if (!userId) return { status: "error" }
  try {
    const store = createSupabaseRetroStore()
    const ticketStore = createSupabaseTicketStore()
    const result = await startNextSprint(
      {
        saveWorkOnNext: async (id) => {
          const last = await store.lastFinishedRun(id)
          if (last) await ensureWorkOnNext(createSupabaseMemoryStore(), { userId: id, sprintRunId: last.id, sprintPosition: last.position })
        },
        startNext: (id) => store.startNext(id),
        ensureTicketRuns: (runId) => ensureTicketRuns({ store: ticketStore, standups: createSupabaseStandupWriter() }, runId),
      },
      userId,
    )
    if (!result.ok) return { status: "error" }
  } catch (error) {
    console.error(errorLine("start next sprint failed", error, "app"))
    return { status: "error" }
  }
  revalidatePath("/app", "layout")
  // redirect() throws, so it stays outside try/catch. https://nextjs.org/docs/app/api-reference/functions/redirect
  redirect("/app")
}
