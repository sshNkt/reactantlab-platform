const BRANCH = /^slot-(\d+)(?:-|$)/i
const TITLE = /\bSLOT-(\d+)\b/i

/** `slot-102-free-slots` (any case, with or without `refs/heads/`) -> SLOT-102. */
export function ticketCodeFromBranch(ref: string | null | undefined): string | null {
  if (!ref) return null
  const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
  const m = BRANCH.exec(name)
  return m ? `SLOT-${m[1]}` : null
}

/** First `SLOT-NNN` in a PR title. */
export function ticketCodeFromTitle(title: string | null | undefined): string | null {
  const m = title ? TITLE.exec(title) : null
  return m ? `SLOT-${m[1]}` : null
}

export function branchName(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
}
