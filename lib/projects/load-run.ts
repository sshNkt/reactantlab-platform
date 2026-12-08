import "server-only"
import { cache } from "react"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getInstallationClient } from "@/lib/github/server"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { reconcileInvite } from "@/lib/projects/reconcile"
import { recordJoined } from "@/lib/tickets/handle-event"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { RunView } from "@/lib/projects/start-project"

/**
 * The user's finished run with its invite status reconciled against GitHub (moved from the old /app page,
 * behaviour unchanged). Cached per request: Home and Settings share one lookup.
 */
export const loadRun = cache(async (userId: string, githubId: number, login: string): Promise<RunView | null> => {
  const supabase = await createClient()
  // RLS limits this to the user's own runs; the filter by user is a second guard in case the entry point is refactored (RL-50).
  // Filters: https://supabase.com/docs/reference/javascript/eq
  const { data } = await supabase
    .from("sprint_runs")
    .select("id, repo, repo_id, invite_status, invited_at, invite_checked_at, access_revoked_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()

  // repo_id is set only when setup finished; a reserved-but-unfinished run shows the start button again.
  if (!data?.repo || data.repo_id === null) return null
  const current: RunView = {
    id: data.id,
    repo: data.repo,
    repo_id: Number(data.repo_id),
    invite_status: data.invite_status as RunView["invite_status"],
    invited_at: data.invited_at,
    invite_checked_at: data.invite_checked_at,
  }
  // RL-17: access was taken away and the repository is archived (GitHub answers 403): the invite is not asked about again, the stored state is shown.
  if (data.access_revoked_at) return current
  const store = createSupabaseStartStore(createAdminClient())
  const invite_status = await reconcileInvite(current, { id: githubId, login }, {
    getGh: () => getInstallationClient(),
    setStatus: (status) => store.setInviteStatus(userId, current.repo_id, status),
    markChecked: (at) => store.touchInviteChecked(userId, current.repo_id, at),
    // Same dedupe key as the `member` webhook: "You joined <repo>" is written once, whichever path sees the accepted invite first.
    onAccepted: () => recordJoined({ store: createSupabaseTicketStore() }, { id: current.id, user_id: userId }, current.repo),
  })
  return { ...current, invite_status }
})
