"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getInstallationClient, getOrg } from "@/lib/github/server"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { startProject } from "@/lib/projects/start-project"
import { createSupabaseStandupWriter } from "@/lib/standup/store"
import { errorLine } from "@/lib/tickets/errors"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import { isTicketCode, recordRead } from "@/lib/tickets/read"
import { resendInvite } from "@/lib/projects/resend-invite"

export type StartProjectState = { status: "idle" } | { status: "error" } | { status: "done" }

// No input: the user comes from the session. Access is re-checked inside startProject.
export async function startProjectAction(): Promise<StartProjectState> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { status: "error" }

  try {
    const result = await startProject(user.id, {
      store: createSupabaseStartStore(createAdminClient()),
      getGh: () => getInstallationClient(),
      org: getOrg(),
      ensureTicketRuns: (runId) => ensureTicketRuns({ store: createSupabaseTicketStore(), standups: createSupabaseStandupWriter() }, runId),
    })
    if (!result.ok) return { status: "error" }
  } catch (error) {
    // Missing env or client setup; no secrets in the message.
    console.error(errorLine("start project: setup failed", error, "app"))
    return { status: "error" }
  }
  revalidatePath("/app")
  return { status: "done" }
}

export async function resendInviteAction(): Promise<StartProjectState> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { status: "error" }

  try {
    const result = await resendInvite(user.id, {
      store: createSupabaseStartStore(createAdminClient()),
      getGh: () => getInstallationClient(),
    })
    if (!result.ok) return { status: "error" }
  } catch (error) {
    console.error(errorLine("resend invite: setup failed", error, "app"))
    return { status: "error" }
  }
  revalidatePath("/app")
  return { status: "done" }
}

/**
 * Step Read: the ticket page was opened. Called from a client effect: it records a user event (reconcile and ensureTicketRuns do write while a screen renders, by agreement, but only to repair state).
 * Input is checked (ticket code shape); the user comes from the session; the write is a single conditional update.
 * No revalidation: the page already treats an open ticket as read, nothing on it changes.
 * https://nextjs.org/docs/app/getting-started/mutating-data#useeffect
 */
export async function markTicketReadAction(code: string): Promise<void> {
  if (!isTicketCode(code)) return
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return
  try {
    await recordRead(user.id, code)
  } catch (error) {
    console.error(errorLine("mark ticket read failed", error))
  }
}
