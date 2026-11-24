import type { GradeGithub } from "./github"
import type { TicketStore } from "./store"

export type TicketDeps = {
  store: TicketStore
  gh: GradeGithub
  now?: () => Date
}

type Clock = { now?: () => Date }
export const nowOf = (deps: Clock): Date => deps.now?.() ?? new Date()
export const isoNow = (deps: Clock): string => nowOf(deps).toISOString()
