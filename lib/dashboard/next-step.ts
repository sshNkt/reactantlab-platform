export type NextStepKey =
  | "waiting"
  | "start"
  | "accept-invite"
  | "resend-invite"
  | "standup"
  | "open-ticket"
  | "see-results"
  | "merge"
  | "retro"
  | "done"

/** Stage of an accepted run. Mock until sprint progress is real (states 5-10). */
export type RunStage = "standup" | "open-ticket" | "see-results" | "merge" | "retro" | "done"

export const DEFAULT_RUN_STAGE: RunStage = "standup"

export type NextStepInput = {
  accessStatus: string
  /** Invite status of the finished run; null when the project is not started (no run, or setup unfinished). */
  inviteStatus: "pending" | "accepted" | "expired" | null
  stage?: RunStage
}

/** Picks the single "next step" of the Home screen (ТЗ дашборд, states 1-10). */
export function pickNextStep({ accessStatus, inviteStatus, stage = DEFAULT_RUN_STAGE }: NextStepInput): NextStepKey {
  if (inviteStatus === "pending") return "accept-invite"
  if (inviteStatus === "expired") return "resend-invite"
  if (inviteStatus === "accepted") return stage
  return accessStatus === "active" ? "start" : "waiting"
}
