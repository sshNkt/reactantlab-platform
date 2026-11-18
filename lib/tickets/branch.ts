/** Same format as the `projects.ticket_prefix` check in the database. */
const PREFIX = /^[A-Z][A-Z0-9]{1,9}$/

/** Only a valid prefix gets a pattern (so nothing can be injected into the RegExp); otherwise nothing matches. */
function validPrefix(prefix: string | null | undefined): string | null {
  return prefix && PREFIX.test(prefix) ? prefix : null
}

/** `<prefix>-NNN-…` (any case, with or without `refs/heads/`), e.g. `slot-102-free-slots` with prefix SLOT -> SLOT-102. */
export function ticketCodeFromBranch(ref: string | null | undefined, prefix: string | null | undefined): string | null {
  const p = validPrefix(prefix)
  if (!ref || !p) return null
  const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
  const m = new RegExp(`^${p}-(\\d+)(?:-|$)`, "i").exec(name)
  return m ? `${p}-${m[1]}` : null
}

/** First `<PREFIX>-NNN` in a PR title. */
export function ticketCodeFromTitle(title: string | null | undefined, prefix: string | null | undefined): string | null {
  const p = validPrefix(prefix)
  const m = title && p ? new RegExp(`\\b${p}-(\\d+)\\b`, "i").exec(title) : null
  return m && p ? `${p}-${m[1]}` : null
}

export function branchName(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
}
