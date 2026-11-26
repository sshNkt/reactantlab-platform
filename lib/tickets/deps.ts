import type { GradeGithub } from "./github"
import type { AppBot, KaiFile, KaiGithub } from "./kai-github"
import type { TicketStore } from "./store"

/** What Kai needs to open his PR in a student's repository. Absent: the ticket loop works without it (no PR is created). */
export type KaiDeps = { github: KaiGithub; loadFiles: () => Promise<KaiFile[]>; /** The bot user of our App (cached per process); tells Kai's PRs and pushes from other bots'. */ bot: () => Promise<AppBot> }

export type TicketDeps = {
  store: TicketStore
  gh: GradeGithub
  kai?: KaiDeps
  now?: () => Date
}

type Clock = { now?: () => Date }
export const nowOf = (deps: Clock): Date => deps.now?.() ?? new Date()
export const isoNow = (deps: Clock): string => nowOf(deps).toISOString()
