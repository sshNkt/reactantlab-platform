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

/**
 * Ticket of a branch by its exact name (`tickets.branch_name`), for tickets whose branch is not `<prefix>-NNN-…`
 * (code_review: Kai's branch `kai/cancel-booking`). A ticket whose `branch_name` follows the template is never matched here:
 * for it the template rule decides (any suffix after the number).
 */
export function ticketByCustomBranch<T extends { branch_name: string; code: string }>(tickets: readonly T[], ref: string | null | undefined, prefix: string | null | undefined): T | null {
  if (!ref) return null
  const name = branchName(ref)
  return tickets.find((t) => t.branch_name === name && ticketCodeFromBranch(t.branch_name, prefix) === null) ?? null
}

/** Code of the ticket a branch belongs to: the template `<prefix>-NNN-…`, else the exact `branch_name` of a ticket. */
export function ticketCodeOfBranch(tickets: readonly { branch_name: string; code: string }[], ref: string | null | undefined, prefix: string | null | undefined): string | null {
  return ticketCodeFromBranch(ref, prefix) ?? ticketByCustomBranch(tickets, ref, prefix)?.code ?? null
}

/** Same set of characters as a safe ref in a compare URL: others are skipped. A slash is allowed (`kai/cancel-booking`), not at the ends and not as `..`. */
export const SAFE_BRANCH = /^(?!\/)(?!.*\.\.)(?!.*\/$)[A-Za-z0-9._/-]+$/
