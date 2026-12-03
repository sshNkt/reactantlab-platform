// Pure helpers on unified diff text (as GitHub returns it). Imports carry no runtime dependencies.

const LOCKFILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json", "bun.lockb"])

/**
 * `diff --git a/<path> b/<path>`: the path, only when old and new are the same and the split is unambiguous (the rest after `a/` is exactly
 * `P b/P`). A rename, a copy, a path that makes the split ambiguous or a quoted header gives null: such a section goes to the AI as it is.
 */
function pathOfHeader(line: string): string | null {
  const prefix = "diff --git a/"
  if (!line.startsWith(prefix)) return null
  const rest = line.slice(prefix.length)
  if (rest.length < 5 || rest.length % 2 === 0) return null
  const n = (rest.length - 3) / 2
  const path = rest.slice(0, n)
  return rest.slice(n, n + 3) === " b/" && rest.slice(n + 3) === path && path !== "" ? path : null
}

const MOVE_LINE = /^(rename|copy) (from|to) /m

/**
 * Drizzle snapshots live in `<out>/meta`: `out: "./drizzle"` in `drizzle.config.ts` of slotly-reference (all tags v0-v6), drizzle-kit writes
 * `_journal.json` and `<n>_snapshot.json` there. Only this path from the root of the repo counts (`foo/drizzle/meta/...` is not touched).
 */
export const DRIZZLE_SNAPSHOT_DIR = "drizzle/meta/"

const DRIZZLE_SNAPSHOT_PATH = /^drizzle\/meta\/(_journal|\d+_snapshot)\.json$/

const isDrizzleSnapshot = (path: string): boolean => DRIZZLE_SNAPSHOT_PATH.test(path)
const isLockfile = (path: string): boolean => LOCKFILES.has(path.split("/").pop() ?? "")

/** Every section of the diff whose path `label` names is replaced by one line `(<label> <path> changed, N lines omitted)`. */
function replaceSections(diff: string, label: (path: string) => string | null): string {
  return diff
    .split(/^(?=diff --git )/m)
    .map((section) => {
      const path = pathOfHeader(section.split("\n", 1)[0])
      // A rename or a copy is never replaced: the content moved and the AI must see it.
      const name = path === null || MOVE_LINE.test(section) ? null : label(path)
      if (path === null || name === null) return section
      const lines = section.endsWith("\n") ? section.split("\n").length - 1 : section.split("\n").length
      return `(${name} ${path} changed, ${lines} lines omitted)\n`
    })
    .join("")
}

/**
 * Each section of a lock file (package-lock.json, yarn.lock, pnpm-lock.yaml, npm-shrinkwrap.json, bun.lockb, in any directory) is
 * replaced by one line. package.json and everything else stay as they are.
 */
export const filterLockfiles = (diff: string): string => replaceSections(diff, (p) => (isLockfile(p) ? "lockfile" : null))

/**
 * The diff as the AI gets it (RL-19): lock files as in filterLockfiles, and the Drizzle snapshots (`_journal.json`, `<n>_snapshot.json` in `drizzle/meta/`) are cut the same way.
 * SQL of the migrations (`drizzle/*.sql`) and everything else stay. The hash of the review (`diff_hash`) is taken from the unfiltered diff.
 */
export const filterForReview = (diff: string): string =>
  replaceSections(diff, (p) => (isLockfile(p) ? "lockfile" : isDrizzleSnapshot(p) ? "drizzle snapshot" : null))

/** Added lines of the diff (`+`, without the `+++` file header), joined by newlines, without the leading `+`. */
export function addedLines(diff: string): string {
  return diff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n")
}

/** The code lines of a diff without the markers: headers (diff --git, index, ---, +++, @@) dropped, the first character (+, - or space) of every other line removed. */
export function diffCode(diff: string): string {
  return diff
    .split("\n")
    .filter((l) => !/^(diff --git |index |--- |\+\+\+ |@@)/.test(l))
    .map((l) => (/^[+\- ]/.test(l) ? l.slice(1) : l))
    .join("\n")
}

export const byteLength = (text: string): number => new TextEncoder().encode(text).length
