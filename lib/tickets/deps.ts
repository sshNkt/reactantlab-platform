import type { GradeGithub } from "./github"
import type { AppBot, KaiFile, KaiGithub } from "./kai-github"
import type { MemoryStore } from "@/lib/memory/ensure"
import type { StandupWriter } from "@/lib/standup/ensure"
import type { ReviewHooks } from "@/lib/reviews/on-grade"
import type { RatePause } from "@/lib/github/rate-pause"
import type { TicketStore } from "./store"
import type { IncidentDeps } from "@/lib/incidents/types"

/** What Kai needs to open his PR in a student's repository. Absent: the ticket loop works without it (no PR is created). */
export type KaiDeps = { github: KaiGithub; loadFiles: () => Promise<KaiFile[]>; /** The bot user of our App (cached per process); tells Kai's PRs and pushes from other bots'. */ bot: () => Promise<AppBot> }

export type TicketDeps = {
  store: TicketStore
  gh: GradeGithub
  kai?: KaiDeps
  /** RL-10: writes the standup snapshot of a ticket that became available. Absent: no standups are written (tests of the loop itself). */
  standups?: StandupWriter
  /** RL-10: called after a red (failed) grade run was counted; the chat adds Kai's offer after the second red run in a row. */
  onRedRun?: (ticketRunId: string, userId: string) => Promise<void>
  /** RL-09: writes the review record of a counted grade run (and starts the worker where the caller wants it). Absent: no reviews are recorded. */
  reviews?: ReviewHooks
  /** RL-11: the team memory is recomputed from the history when a ticket closes (and by the reconcile). Absent: no notes are written. */
  memory?: MemoryStore
  now?: () => Date
  /**
   * RL-25: the pause after the GitHub rate limit. While it runs the reconcile, the sweep and the webhook do not ask GitHub; a limit that is
   * caught is saved here. Real requests are also stopped at the client (lib/github/server.ts). Absent: no pause (tests of the loop itself).
   */
  pause?: RatePause
  /** RL-17: record of workflows that are not grade.yml and the notice to the owner. Absent: no incidents are recorded (tests of the loop itself). */
  incidents?: IncidentDeps
}

type Clock = { now?: () => Date }
export const nowOf = (deps: Clock): Date => deps.now?.() ?? new Date()
export const isoNow = (deps: Clock): string => nowOf(deps).toISOString()
