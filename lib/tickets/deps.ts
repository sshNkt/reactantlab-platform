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

export function errorText(error: unknown): string {
  const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : undefined
  const message = error instanceof Error ? error.message.split("\n")[0] : "unknown"
  return `${status ? `HTTP ${status}: ` : ""}${message}`
}
