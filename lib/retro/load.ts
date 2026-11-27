import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError } from "@/lib/tickets/errors"
import { loadSprintView } from "@/lib/dashboard/load-sprint"
import { repoUrlFromName } from "@/lib/projects/repo-url"
import type { RetroView } from "@/lib/dashboard/types"
import { buildRetroView, retroAction, type RetroAction } from "./view"

/** What the student already did with the form: nothing, sent it, or skipped it. */
export type FeedbackState = "none" | "sent" | "skipped"

export type RetroPageData =
  | { finished: false }
  | { finished: true; sprintRunId: string; view: RetroView; feedback: FeedbackState; action: RetroAction }

/**
 * Retro of the current sprint: the active run when it is finished, otherwise the last finished one (same choice as the other
 * screens, `loadSprintView`). Run `reconcileForScreen` first. Throws on a database error (the error boundary shows it).
 */
export async function loadRetro(userId: string): Promise<RetroPageData> {
  const sprint = await loadSprintView(userId)
  if (!sprint) return { finished: false }
  const { run, tickets } = sprint
  const completedAt = run.completed_at
  if (completedAt === null || tickets.length === 0 || !tickets.every((t) => t.status === "done")) return { finished: false }

  const db = createAdminClient()
  const [runRow, sprintRow, feedbackRow] = await Promise.all([
    db.from("sprint_runs").select("created_at").eq("id", run.id).single(),
    db.from("sprints").select("title").eq("id", run.sprint_id).single(),
    db.from("retro_feedback").select("skipped").eq("sprint_run_id", run.id).maybeSingle(),
  ])
  if (runRow.error) throw new DbError("sprint_runs select", runRow.error.message, runRow.error.code)
  if (sprintRow.error) throw new DbError("sprints select", sprintRow.error.message, sprintRow.error.code)
  if (feedbackRow.error) throw new DbError("retro_feedback select", feedbackRow.error.message, feedbackRow.error.code)

  const view = buildRetroView({
    sprintPosition: run.sprint_position,
    title: sprintRow.data.title as string,
    startedAt: runRow.data.created_at as string,
    completedAt,
    tickets,
  })
  const feedback: FeedbackState = !feedbackRow.data ? "none" : feedbackRow.data.skipped ? "skipped" : "sent"
  return { finished: true, sprintRunId: run.id, view, feedback, action: retroAction(run.sprint_position, repoUrlFromName(run.repo)) }
}
