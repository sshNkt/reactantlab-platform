import { dashboardCopy } from "@/lib/copy"
import { ticketCommands } from "./ticket-commands"

/** Steps in the guide of the first ticket (RL-66). */
export const GUIDE_STEPS = 6

/** The guide goes to the first ticket of Sprint 1 only, while it is open and the branch has not been pushed (RL-66). */
export function showFirstTicketGuide(input: {
  sprintPosition: number
  ticket: { position: number; status: string; type: string; branch_pushed_at: string | null }
}): boolean {
  const { sprintPosition, ticket } = input
  return (
    sprintPosition === 1 &&
    ticket.position === 1 &&
    ticket.status !== "locked" &&
    ticket.status !== "done" &&
    ticket.type !== "code_review" &&
    ticket.branch_pushed_at === null
  )
}

export type GuideStep = { title: string; text: string; commands: string[] }

/** The directory `git clone` creates: the last path segment of the already checked `repoUrl` (so `cd <dir>` never gets an unchecked name). */
const repoDirOf = (repoUrl: string | null): string | null => {
  const name = repoUrl?.split("/").pop()
  return name ? name : null
}

/**
 * The six steps with their commands. The clone, branch and push commands come from `ticketCommands` (one source with the Commands panel).
 * Without a repository address (`repoUrl` null) step 1 has no commands.
 */
export function guideSteps(input: { repo: string | null; repoUrl: string | null; branch: string; code: string }): GuideStep[] {
  const { repoUrl, branch, code } = input
  const known = ticketCommands("feature", branch, repoUrl)
  const pick = (id: string) => known.find((c) => c.id === id)?.command
  const clone = pick("clone")
  const dir = repoDirOf(repoUrl)
  const commands: string[][] = [
    clone && dir ? [clone, `cd ${dir}`] : [],
    // `npm ci`, not `npm install`: it leaves package-lock.json untouched. `npm install` rewrites it, `git add .` puts it in the PR, and the lock is a protected file (tests_or_ci_modified).
    ["npm ci", "npm run dev"],
    [],
    [pick("checkout")].filter((c): c is string => c !== undefined),
    [],
    ["git add .", `git commit -m "${code}: first version"`, pick("push")].filter((c): c is string => c !== undefined),
  ]
  return dashboardCopy.ticket.guide.steps.map((s, i) => ({ ...s, commands: commands[i] }))
}

/** Where the guide is at: the step (1..6) and whether the student skipped it. */
export type GuideState = { step: number; hidden: boolean }
export const GUIDE_START: GuideState = { step: 1, hidden: false }

export const guideStorageKey = (runId: string): string => `rl:first-ticket-guide:${runId}`

/** The stored value is untrusted: a JSON object with an integer `step` in 1..6 and an optional boolean `hidden`; anything else starts over. */
export function parseGuideState(raw: string | null | undefined): GuideState {
  if (typeof raw !== "string") return GUIDE_START
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== "object" || value === null) return GUIDE_START
    const { step, hidden } = value as { step?: unknown; hidden?: unknown }
    if (typeof step !== "number" || !Number.isInteger(step) || step < 1 || step > GUIDE_STEPS) return GUIDE_START
    return { step, hidden: hidden === true }
  } catch {
    return GUIDE_START
  }
}

export const serializeGuideState = (state: GuideState): string => JSON.stringify({ step: state.step, hidden: state.hidden })

/** Reads the raw value; no storage, a blocked one or one that throws gives null. */
export function readGuideRaw(getStorage: () => Pick<Storage, "getItem"> | null | undefined, runId: string): string | null {
  try {
    const raw = getStorage()?.getItem(guideStorageKey(runId))
    return typeof raw === "string" ? raw : null
  } catch {
    return null
  }
}

/** Writes the value; false when the storage is missing or refuses. */
export function writeGuideRaw(getStorage: () => Pick<Storage, "setItem"> | null | undefined, runId: string, state: GuideState): boolean {
  try {
    const storage = getStorage()
    if (!storage) return false
    storage.setItem(guideStorageKey(runId), serializeGuideState(state))
    return true
  } catch {
    return false
  }
}
