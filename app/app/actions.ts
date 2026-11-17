"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getInstallationClient, getOrg } from "@/lib/github/server"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { startProject } from "@/lib/projects/start-project"
import { ensureTicketRuns } from "@/lib/tickets/start"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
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
      ensureTicketRuns: (runId) => ensureTicketRuns({ store: createSupabaseTicketStore() }, runId),
    })
    if (!result.ok) return { status: "error" }
  } catch (error) {
    // Missing env or client setup; no secrets in the message.
    console.error("start project: setup failed", error instanceof Error ? error.message : "unknown")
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
    console.error("resend invite: setup failed", error instanceof Error ? error.message : "unknown")
    return { status: "error" }
  }
  revalidatePath("/app")
  return { status: "done" }
}
