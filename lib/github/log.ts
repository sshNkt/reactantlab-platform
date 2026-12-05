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

/** `<METHOD> <path> - <status> with id <id> in <n>ms` (plugin-request-log): only the status is taken. */
const REQUEST_STATUS = /^[A-Z]+ \S+ - (\d{3}) with id /

/** `[@octokit/auth-app] ...`: only the package name is kept as a label. */
const SOURCE = /^\[@octokit\/([a-z-]+)\]/

const first = (args: unknown[]): string => (typeof args[0] === "string" ? args[0] : "")

export function formatGithubError(args: unknown[]): string {
  const status = REQUEST_STATUS.exec(first(args))?.[1]
  return status === undefined ? "[github] request failed" : `[github] request failed status=${status}`
}

export function formatGithubWarning(args: unknown[]): string {
  const source = SOURCE.exec(first(args))?.[1]
  return source === undefined ? "[github] warning" : `[github] warning source=${source}`
}

export const githubLog: PlatformLog = {
  debug: noop,
  info: noop,
  warn: (...args) => console.warn(formatGithubWarning(args)),
  error: (...args) => console.error(formatGithubError(args)),
}
