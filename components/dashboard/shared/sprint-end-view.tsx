import { dashboardCopy } from "@/lib/copy"
import type { NextStep } from "@/lib/dashboard/next-step"
import { LinkButton } from "./link-button"

const { nextStep } = dashboardCopy

/** Line and button of states 9 and 10 of "Next step"; shared by Home and the ticket finale (RL-55), so the texts and links exist once. */
export function sprintEndView(
  step: Extract<NextStep, { key: "retro" | "done" }>,
  repoUrl: string | null
): { line: string; action: React.ReactNode } {
  if (step.key === "retro") {
    return { line: nextStep.sprintDone(step.sprint), action: <LinkButton href="/app/retro">{nextStep.openRetro}</LinkButton> }
  }
  return {
    line: nextStep.allDone,
    action: repoUrl ? (
      <LinkButton href={repoUrl} external>
        {nextStep.viewWork}
      </LinkButton>
    ) : null,
  }
}
