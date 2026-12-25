import type { PullFile, PullFiles } from "./github"
import { scanSecrets } from "./secrets"
import type { BlockDetail, GradeBlockReason } from "./types"

/** Files that change what the tests run against (docs/contracts/grade-report.md): a PR that touches them is `tests_or_ci_modified`. */
export const BLOCKED_PREFIXES = [".github/", "tests/"] as const
/** Dependency files in the root: changing them can change what the tests run against. */
export const BLOCKED_FILES = ["package.json", "package-lock.json"] as const

export const isBlockedPath = (p: string): boolean => BLOCKED_PREFIXES.some((prefix) => p.startsWith(prefix)) || (BLOCKED_FILES as readonly string[]).includes(p)

/** Default limit of files outside the ticket (`tickets.outside_limit`); a PR is blocked when it has MORE than the limit. */
export const DEFAULT_OUTSIDE_LIMIT = 3
/** Paths kept for a block (the screen shows five; `count` keeps the real number). */
export const MAX_BLOCK_PATHS = 20
export const MAX_PATH_CHARS = 300

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `*` = any name inside one folder (no `/`), `**` = any depth (also `/`). The mask must match the whole path. */
export function maskToRegExp(mask: string): RegExp {
  const source = mask
    .split("**")
    .map((part) => part.split("*").map(escapeRegExp).join("[^/]*"))
    .join(".*")
  return new RegExp(`^${source}$`)
}

export const matchesMask = (path: string, mask: string): boolean => maskToRegExp(mask).test(path)

/**
 * Files of the PR that are outside all masks of the ticket. `.github/`, `tests/`, `package.json` and `package-lock.json` are not counted (the
 * block `tests_or_ci_modified` catches them). A rename counts once, by the new path; a deleted file counts. Order of the PR, no repeats.
 */
export function filesOutside(files: ReadonlyArray<Pick<PullFile, "path">>, masks: readonly string[]): string[] {
  const matchers = masks.map(maskToRegExp)
  const out: string[] = []
  for (const { path } of files) {
    if (isBlockedPath(path) || matchers.some((m) => m.test(path)) || out.includes(path)) continue
    out.push(path)
  }
  return out
}

const capPaths = (paths: readonly string[]): string[] => paths.slice(0, MAX_BLOCK_PATHS).map((p) => p.slice(0, MAX_PATH_CHARS))

/** Statuses of a PR file that exist in main under this very name: checking the file out from origin/main brings it back. */
const RESTORABLE_STATUSES: readonly string[] = ["modified", "removed", "changed"]

/**
 * RL-68: true only when every protected path can be restored from main by name: the list is complete, no path was cut by `capPaths`, and
 * each path is the `path` (not `previousPath`) of a PR file that was modified, removed or changed. Added, copied, renamed files and paths
 * without an entry in `files` are not restorable.
 */
function isRestorable(listing: PullFiles, protectedPaths: readonly string[]): boolean {
  if (listing.truncated || protectedPaths.length === 0) return false
  return protectedPaths.every((p) => p.length < MAX_PATH_CHARS && listing.files.some((f) => f.path === p && RESTORABLE_STATUSES.includes(f.status)))
}

export type BlockDecision = { reason: GradeBlockReason; detail: BlockDetail | null }
export type BlockCheck = {
  block: BlockDecision | null
  /** Files whose content could not be checked for secrets (no patch). The caller logs `secret_scan_skipped` once, without any path. */
  scanSkipped: number
}

/**
 * One decision for every path of the grade (webhook, reconcile, late pass), from ONE read of the PR files. Order of reasons:
 * secret_in_code -> tests_or_ci_modified -> diff_outside_ticket; the first that applies is the only one. A list of files that is cut
 * (`truncated`) is a tests_or_ci_modified block, as before, unless a secret is found in the part that was read.
 * `scope`: masks of the ticket (null = no "outside the ticket" check); `limit`: files outside the masks that are still allowed.
 */
export function decideBlock(listing: PullFiles, scope: readonly string[] | null, limit: number): BlockCheck {
  const scan = scanSecrets(listing.files)
  if (scan.findings.length > 0) {
    const paths = [...new Set(scan.findings.map((f) => f.path))]
    return { block: { reason: "secret_in_code", detail: { paths: capPaths(paths), count: paths.length, limit: null } }, scanSkipped: scan.skipped }
  }
  if (listing.truncated) return { block: { reason: "tests_or_ci_modified", detail: null }, scanSkipped: scan.skipped }
  const protectedPaths = [...new Set(listing.paths.filter(isBlockedPath))]
  if (protectedPaths.length > 0) {
    const detail: BlockDetail = { paths: capPaths(protectedPaths), count: protectedPaths.length, limit: null, restorable: isRestorable(listing, protectedPaths) }
    return { block: { reason: "tests_or_ci_modified", detail }, scanSkipped: scan.skipped }
  }
  if (scope !== null) {
    const outside = filesOutside(listing.files, scope)
    if (outside.length > limit) {
      return { block: { reason: "diff_outside_ticket", detail: { paths: capPaths(outside), count: outside.length, limit } }, scanSkipped: scan.skipped }
    }
  }
  return { block: null, scanSkipped: scan.skipped }
}
