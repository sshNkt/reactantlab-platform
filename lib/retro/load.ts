import "server-only"
import { logUnlessUserGone } from "@/lib/account/user-gone-server"
import { createAdminClient } from "@/lib/supabase/admin"
import { DbError, logError } from "@/lib/tickets/errors"
import { loadSprintView } from "@/lib/dashboard/load-sprint"
import { createSupabaseMemoryStore } from "@/lib/memory/store"
import { repoUrlFromName } from "@/lib/projects/repo-url"
import type { RetroView } from "@/lib/dashboard/types"
import { countQuestions, loadRemarkTickets, type RunRef } from "./facts"
import { buildRemarks, type TeamRemark } from "./remarks"
import { buildRetroView, retroAction, type RetroAction } from "./view"
import { ensureWorkOnNext } from "./work-on-next"

/** What the student already did with the form: nothing, sent it, or skipped it. */
export type FeedbackState = "none" | "sent" | "skipped"

export type RetroPageData =
  | { finished: false }
  | {
      finished: true
      sprintRunId: string
      view: RetroView
      remarks: TeamRemark[]
      /** Text of the "Work on next" block, or null (no source: the block is hidden). */
      workOnNext: string | null
      feedback: FeedbackState
      action: RetroAction
    }

/**
 * Retro of the current sprint: the active run when it is finished, otherwise the last finished one (same choice as the other
 * screens, `loadSprintView`). Run `reconcileForScreen` first. Throws on a database error (the error boundary shows it).
 * Work on next is written to the memory here (idempotent); a failed write is only logged, the text is shown anyway.
 */
export async function loadRetro(userId: string): Promise<RetroPageData> {
  const sprint = await loadSprintView(userId)
  if (!sprint) return { finished: false }
  const { run, tickets } = sprint
  const completedAt = run.completed_at
  if (completedAt === null || tickets.length === 0 || !tickets.every((t) => t.status === "done")) return { finished: false }

  const db = createAdminClient()
  const refs: RunRef[] = tickets.map((t) => ({ id: t.id, code: t.code, position: t.position, type: t.type, head_sha: t.head_sha }))
  const [runRow, sprintRow, feedbackRow, questions, remarkTickets] = await Promise.all([
    db.from("sprint_runs").select("created_at").eq("id", run.id).single(),
    db.from("sprints").select("title").eq("id", run.sprint_id).single(),
    db.from("retro_feedback").select("skipped").eq("sprint_run_id", run.id).maybeSingle(),
    countQuestions(db, userId, refs.map((r) => r.id)),
    loadRemarkTickets(db, userId, refs),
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
    questions,
  })
  let workOnNext: string | null = null
  try {
    workOnNext = await ensureWorkOnNext(createSupabaseMemoryStore(db), { userId, sprintRunId: run.id, sprintPosition: run.sprint_position })
  } catch (error) {
    if (!(await logUnlessUserGone(error, userId, "retro"))) logError("work on next read failed", error, "retro") // the retro opens without the block
  }
  const feedback: FeedbackState = !feedbackRow.data ? "none" : feedbackRow.data.skipped ? "skipped" : "sent"
  const remarks = buildRemarks({ sprintPosition: run.sprint_position, days: view.days, tickets: remarkTickets })
  return { finished: true, sprintRunId: run.id, view, remarks, workOnNext, feedback, action: retroAction(run.sprint_position, repoUrlFromName(run.repo)) }
}
