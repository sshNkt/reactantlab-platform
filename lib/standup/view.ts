import type { StandupView } from "@/lib/dashboard/types"
import type { StandupRow } from "./store"

const toView = (r: StandupRow): StandupView & { id: string } => ({ id: r.id, day: r.day, sprint: r.sprint, date: r.createdAt, lines: r.lines })

/**
 * Today's standup = the one of the ticket being worked on (`currentCode`); when that ticket has none (sprint done, no standup
 * written), the newest one. The others, newest first, are "Earlier standups".
 */
export function splitStandups(rows: ReadonlyArray<StandupRow>, currentCode: string | null): { today: (StandupView & { id: string }) | null; earlier: Array<StandupView & { id: string }> } {
  const sorted = [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const today = sorted.find((r) => r.ticketCode === currentCode) ?? sorted[0] ?? null
  return { today: today ? toView(today) : null, earlier: sorted.filter((r) => r !== today).map(toView) }
}

/** Home next step 5: the standup of the ticket being worked on exists and has not been read. */
export const hasUnreadStandup = (rows: ReadonlyArray<StandupRow>, currentCode: string | null): boolean =>
  currentCode !== null && rows.some((r) => r.ticketCode === currentCode && r.readAt === null)
