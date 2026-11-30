import type { PersonaKey, StandupLine } from "@/lib/dashboard/types"

const ORDER: readonly PersonaKey[] = ["ana", "kai", "noor"]

export type StandupVars = { /** GitHub login of the user. */ name: string; /** Ticket code, e.g. SLOT-102. */ ticket: string }

/** Only these two placeholders are known; any other `{...}` in a text (e.g. `/api/services/{id}`) stays as it is. */
export function fillPlaceholders(text: string, vars: StandupVars): string {
  return text.split("{name}").join(vars.name).split("{ticket}").join(vars.ticket)
}

/**
 * `tickets.standup_skeleton` (`{ana, kai, noor}`) -> the replies of the snapshot, in the order Ana, Kai, Noor, with the simple
 * substitutions done. A missing or empty reply is skipped. Substitutions from memory are not done here: the retro addendum is added at display (./from-retro.ts).
 */
export function linesFromSkeleton(skeleton: unknown, vars: StandupVars): StandupLine[] {
  if (typeof skeleton !== "object" || skeleton === null || Array.isArray(skeleton)) return []
  const source = skeleton as Record<string, unknown>
  return ORDER.flatMap((persona) => {
    const text = source[persona]
    return typeof text === "string" && text.trim() !== "" ? [{ persona, text: fillPlaceholders(text, vars) }] : []
  })
}

/** `standups.lines` (jsonb) -> typed list; rows that are not `{persona, text}` are dropped. */
export function parseLines(value: unknown): StandupLine[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const { persona, text } = item as { persona?: unknown; text?: unknown }
    return ORDER.includes(persona as PersonaKey) && typeof text === "string" ? [{ persona: persona as PersonaKey, text }] : []
  })
}
