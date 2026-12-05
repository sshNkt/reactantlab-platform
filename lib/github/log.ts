/**
 * RL-41: the Octokit logger of the platform. @octokit/plugin-request-log writes `GET /repos/<org>/<repo> - 404 with id ... in ...ms`
 * through `log.error`, and the path holds a student's login. Nothing of the original text is printed: only a status or a source label.
 * https://github.com/octokit/core.js#logging
 */

export interface PlatformLog {
  debug: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

const noop = (): void => undefined

/** `<METHOD> <path> - <status> with id <id> in <n>ms` (plugin-request-log): the method, status and request id are taken, never the path. */
const REQUEST_LINE = /^([A-Z]+) \S+ - (\d{3}) with id (\S+) in /
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
/** GitHub request ids look like `1A2B:3C4D:...`; anything else is dropped. */
const REQUEST_ID = /^[A-Za-z0-9:_-]{1,80}$/

/** `[@octokit/auth-app] ...`: only the package name is kept as a label. */
const SOURCE = /^\[@octokit\/([a-z-]+)\]/
/** Deprecation and rename notices of Octokit (`... is deprecated`, `octokit.x.y() has been renamed ...`). */
const DEPRECATED = /\bdeprecated\b|\bhas been renamed\b/i

const first = (args: unknown[]): string => (typeof args[0] === "string" ? args[0] : "")

export function formatGithubError(args: unknown[]): string {
  const m = REQUEST_LINE.exec(first(args))
  if (m === null) return "[github] request failed"
  const method = HTTP_METHODS.has(m[1]) ? ` method=${m[1]}` : ""
  const id = REQUEST_ID.test(m[3]) ? ` id=${m[3]}` : ""
  return `[github] request failed${method} status=${m[2]}${id}`
}

export function formatGithubWarning(args: unknown[]): string {
  const text = first(args)
  const source = SOURCE.exec(text)?.[1]
  return `[github] warning${source === undefined ? "" : ` source=${source}`}${DEPRECATED.test(text) ? " kind=deprecated" : ""}`
}

export const githubLog: PlatformLog = {
  debug: noop,
  info: noop,
  warn: (...args) => console.warn(formatGithubWarning(args)),
  error: (...args) => console.error(formatGithubError(args)),
}
