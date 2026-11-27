// Pure helpers on unified diff text (as GitHub returns it). Imports carry no runtime dependencies.

const LOCKFILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json", "bun.lockb"])

/** `diff --git a/<old> b/<new>`: the new path. Paths with spaces work because the last ` b/` wins. */
const pathOfHeader = (line: string): string | null => /^diff --git a\/.* b\/(.+)$/.exec(line)?.[1] ?? null

/**
 * Each section of a lock file (package-lock.json, yarn.lock, pnpm-lock.yaml, npm-shrinkwrap.json, bun.lockb, in any directory) is
 * replaced by one line. package.json and everything else stay as they are.
 */
export function filterLockfiles(diff: string): string {
  return diff
    .split(/^(?=diff --git )/m)
    .map((section) => {
      const path = pathOfHeader(section.split("\n", 1)[0])
      if (path === null || !LOCKFILES.has(path.split("/").pop() ?? "")) return section
      const lines = section.endsWith("\n") ? section.split("\n").length - 1 : section.split("\n").length
      return `(lockfile ${path} changed, ${lines} lines omitted)\n`
    })
    .join("")
}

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
