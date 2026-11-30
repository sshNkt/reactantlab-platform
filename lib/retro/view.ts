import { LAST_SPRINT_POSITION } from "@/lib/dashboard/next-step"
import type { RetroView } from "@/lib/dashboard/types"

const MS_PER_DAY = 86_400_000

/** Midnight UTC of the calendar day of an ISO timestamp, in ms. */
function utcDayStart(iso: string): number {
  const d = new Date(iso)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * Sprint length in calendar days (UTC) from the day the run started to the day it was completed, both included
 * (owner decision 25.11.2026): the same day is 1 day, the next day is 2. Never below 1.
 */
export function sprintDays(startedAt: string, completedAt: string): number {
  return Math.max(1, Math.round((utcDayStart(completedAt) - utcDayStart(startedAt)) / MS_PER_DAY) + 1)
}

export type RetroTicketInput = { code: string; position: number; status: string; attempts: number; merged_at: string | null }

export type RetroInput = {
  sprintPosition: number
  title: string
  startedAt: string
  completedAt: string
  tickets: ReadonlyArray<RetroTicketInput>
  /** Questions of the student to Kai in the sprint: `chat_messages` with role user over every ticket run of the run, closed ones included. */
  questions: number
}

/**
 * The retro summary of a finished sprint. Tiles: tickets closed (done), total tries (sum of `attempts`) and questions to Kai.
 * Timeline: done tickets by merge time, ascending; "Day N" is the order of closing (1..), not the calendar day.
 * The replies of the team and Work on next are not part of it: see ./remarks.ts and ./work-on-next.ts.
 */
export function buildRetroView(input: RetroInput): RetroView {
  const done = input.tickets.filter((t) => t.status === "done")
  const byMerge = [...done].sort((a, b) => {
    if (a.merged_at !== b.merged_at) {
      if (a.merged_at === null) return 1
      if (b.merged_at === null) return -1
      return a.merged_at < b.merged_at ? -1 : 1
    }
    return a.position - b.position
  })
  return {
    sprint: input.sprintPosition,
    name: input.title,
    date: input.completedAt,
    days: sprintDays(input.startedAt, input.completedAt),
    tiles: { closed: done.length, tries: input.tickets.reduce((sum, t) => sum + t.attempts, 0), questions: input.questions },
    timeline: byMerge.map((t, index) => ({ day: index + 1, ticket: t.code, tries: t.attempts })),
  }
}

/** Button under the retro: "Start Sprint 2" while there is a next sprint, "View your work" (the repository) after the last one. */
export type RetroAction = { kind: "start-sprint" } | { kind: "view-work"; repoUrl: string | null }

export function retroAction(sprintPosition: number, repoUrl: string | null): RetroAction {
  return sprintPosition >= LAST_SPRINT_POSITION ? { kind: "view-work", repoUrl } : { kind: "start-sprint" }
}
