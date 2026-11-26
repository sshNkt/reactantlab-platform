import type { GradeGithub } from "./github"
import type { KaiFile, KaiGithub } from "./kai-github"
import type { TicketStore } from "./store"

/** What Kai needs to open his PR in a student's repository. Absent: the ticket loop works without it (no PR is created). */
export type KaiDeps = { github: KaiGithub; loadFiles: () => Promise<KaiFile[]> }

export type TicketDeps = {
  store: TicketStore
  gh: GradeGithub
  kai?: KaiDeps
  now?: () => Date
}

type Clock = { now?: () => Date }
export const nowOf = (deps: Clock): Date => deps.now?.() ?? new Date()
export const isoNow = (deps: Clock): string => nowOf(deps).toISOString()
