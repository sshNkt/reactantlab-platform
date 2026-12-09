/**
 * Errors of the ticket loop and what may be logged about them. A log line carries a controlled code and an HTTP status, never the
 * text of an error (it can hold a URL, a token, a user's data, a database message).
 */

/** GitHub refused the request because the rate limit is used up (primary or secondary). Not a failure of one step: the whole round stops. */
export class GithubRateLimitError extends Error {
  readonly status: number
  /** Seconds to wait (`retry-after`, else `x-ratelimit-reset` minus now); null if GitHub did not say. */
  readonly retryAfterSeconds: number | null
  constructor(status: number, retryAfterSeconds: number | null) {
    super("github rate limited")
    this.name = "GithubRateLimitError"
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/**
 * RL-25: GitHub is not asked at all, the stored pause after the rate limit is still running. A rate limit for everything that already
 * handles one (the round stops, the screen shows what is stored), but it is NOT a new observation of the limit: the pause is not extended for it.
 */
export class GithubPausedError extends GithubRateLimitError {
  constructor(retryAfterSeconds: number | null) {
    super(429, retryAfterSeconds)
    this.name = "GithubPausedError"
  }
}

/** Postgres SQLSTATE (five characters) or a PostgREST code (`PGRST` and three digits); anything else is never printed. https://www.postgresql.org/docs/current/errcodes-appendix.html https://postgrest.org/en/stable/references/errors.html */
const DB_CODE = /^[0-9A-Z]{5}$|^PGRST\d{3}$/
/** The row that the code looks for is not there (no database error code exists for it). */
export const DB_NOT_FOUND = "not_found"

/** The code of a database error as the log may print it: a valid SQLSTATE / PGRST code or `not_found`, else null. */
export const dbCodeOf = (value: unknown): string | null => (typeof value === "string" && (DB_CODE.test(value) || value === DB_NOT_FOUND) ? value : null)

/**
 * A database read or write failed. `what` is a fixed label of the place (a constant of the code); `code` is the database error code
 * (`error.code` of supabase-js), kept only if it has the shape of one. The message (`what: detail`, with the text of the driver) is for the
 * thrower and tests only: the log prints `what` and `code`, never `detail`.
 */
export class DbError extends Error {
  readonly what: string
  readonly code: string | null
  constructor(what: string, detail: string, code?: unknown) {
    super(`${what}: ${detail}`)
    this.name = "DbError"
    this.what = what
    this.code = dbCodeOf(code)
  }
}

/** A grade report could not be used where one was required. */
export class ReportInvalidError extends Error {
  constructor(what: string) {
    super(`report invalid: ${what}`)
    this.name = "ReportInvalidError"
  }
}

export type ErrorCode = "github_rate_limited" | "github_http" | "db_error" | "report_invalid" | "unknown"

const statusOf = (e: unknown): number | undefined => {
  if (typeof e !== "object" || e === null || !("status" in e)) return undefined
  const n = Number((e as { status: unknown }).status)
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined
}

const headerOf = (e: unknown, name: string): string | undefined => {
  const headers = (e as { response?: { headers?: Record<string, unknown> } } | null)?.response?.headers
  const value = headers?.[name]
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined
}

const seconds = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** The documentation says to wait at least a minute when a secondary limit gives no `retry-after`. */
export const SECONDARY_LIMIT_MIN_WAIT_SECONDS = 60

/**
 * 429 is always the rate limit. 403 is the rate limit only with `x-ratelimit-remaining: 0` or `retry-after` (a 403 without them is a
 * permission error). https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
 * Wait: `retry-after` (seconds), else `x-ratelimit-reset` (UTC epoch seconds) minus now, else (429 with no headers, a secondary
 * limit) the documented minimum of 60 s; a 403 without headers of its own gives null.
 */
export function toRateLimit(e: unknown, nowMs: number = Date.now()): GithubRateLimitError | null {
  if (e instanceof GithubRateLimitError) return e
  const status = statusOf(e)
  if (status !== 403 && status !== 429) return null
  const retryAfter = seconds(headerOf(e, "retry-after"))
  if (status === 403 && retryAfter === null && headerOf(e, "x-ratelimit-remaining") !== "0") return null
  const reset = seconds(headerOf(e, "x-ratelimit-reset"))
  const fromReset = reset === null ? null : Math.max(0, Math.ceil(reset - nowMs / 1000))
  const wait = retryAfter ?? fromReset ?? (status === 429 ? SECONDARY_LIMIT_MIN_WAIT_SECONDS : null)
  return new GithubRateLimitError(status, wait)
}

/** A Node system error code (`ECONNRESET`, `ETIMEDOUT`): only this shape, at most 32 characters; anything else is never printed. */
const NODE_CODE = /^E[A-Z0-9_]+$/
const NODE_CODE_MAX = 32
const nodeCodeOf = (e: unknown): string | null => {
  if (typeof e !== "object" || e === null || !("code" in e)) return null
  const code = (e as { code: unknown }).code
  return typeof code === "string" && code.length <= NODE_CODE_MAX && NODE_CODE.test(code) ? code : null
}

export function errorCode(e: unknown): { code: ErrorCode; status?: number; nodeCode?: string } {
  if (e instanceof GithubRateLimitError) return { code: "github_rate_limited", status: e.status }
  if (e instanceof ReportInvalidError) return { code: "report_invalid" }
  if (e instanceof DbError) return { code: "db_error" }
  const status = statusOf(e)
  if (status !== undefined) return { code: "github_http", status }
  const nodeCode = nodeCodeOf(e)
  return nodeCode === null ? { code: "unknown" } : { code: "unknown", nodeCode }
}

/** `<code> status=<n>` (status only when there is one), and ` retry_after=<seconds>` for a rate limit that says how long (a number, not a secret). */
export function codeText(e: unknown): string {
  const { code, status, nodeCode } = errorCode(e)
  const wait = e instanceof GithubRateLimitError && e.retryAfterSeconds !== null ? ` retry_after=${e.retryAfterSeconds}` : ""
  // A database error: the fixed label of the place and, when there is one, the database code (never the message).
  const db = e instanceof DbError ? ` at=${e.what}${e.code === null ? "" : ` code=${e.code}`}` : ""
  const sys = nodeCode === undefined ? "" : ` errno=${nodeCode}`
  return `${code}${status === undefined ? "" : ` status=${status}`}${sys}${wait}${db}`
}

/** `[<prefix>] <where> <code> status=<n>`. `where` is a fixed label of the call site, never data from an error. */
export function errorLine(where: string, e: unknown, prefix = "tickets"): string {
  return `[${prefix}] ${where} ${codeText(e)}`
}

/** For `promise.catch(...)` of a step whose failure must not stop the next one: logs the place and the code (never the text) and goes on. */
export function logAndContinue(where: string, prefix = "tickets"): (e: unknown) => undefined {
  return (e) => {
    logError(where, e, prefix)
    return undefined
  }
}

export function logError(where: string, e: unknown, prefix = "tickets"): void {
  console.error(errorLine(where, e, prefix))
}

/** Learning repositories are named `slotly-<login>` / `p<n>-...`: such `owner/name` pairs are masked even when the organization is unknown. */
const SPRINT_REPO = /\b[A-Za-z0-9_.-]+\/(?:slotly|p\d+)-[A-Za-z0-9_.-]+/gi

/**
 * RL-41: a repository name holds a student's login. Masks `<org>/<repo>` for the configured organization (GITHUB_ORG, not a secret) and
 * any `owner/slotly-...` or `owner/p<n>-...`; other `a/b` text (paths, fractions) stays readable for debugging.
 * Known limits: a bare repository name without an owner and a login on its own are not masked; the fallback mask knows only the prefixes
 * of the learning repositories.
 */
function maskRepoNames(text: string): string {
  const org = process.env.GITHUB_ORG?.trim()
  const escaped = org ? org.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : ""
  const withOrg = escaped === "" ? text : text.replace(new RegExp(`\\b${escaped}/[A-Za-z0-9_.-]+`, "gi"), "<repo>")
  return withOrg.replace(SPRINT_REPO, "<repo>")
}

/** The message is cut to this length before any mask runs (the masks are regexes; a very long text must not make them slow). */
const MAX_RAW_MESSAGE = 2000

/**
 * A short description of an error for the log, safe to print: the class name and the message, with URLs (query strings and all), tokens,
 * `Bearer` values, JWTs and repository names (`org/repo`) cut out, at most 200 characters. Never headers, request bodies or the `request` object of octokit errors.
 */
export function safeDetail(e: unknown): string {
  if (e instanceof DbError) return `what="${e.what}"${e.code === null ? "" : ` code=${e.code}`}`
  const name = e instanceof Error ? e.name : typeof e
  const raw = e instanceof Error ? e.message.slice(0, MAX_RAW_MESSAGE) : ""
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/\b(Bearer|token|Basic)\s+\S+/gi, "$1 <redacted>")
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "<redacted>")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "<redacted>")
  const message = maskRepoNames(cleaned).replace(/\s+/g, " ").trim().slice(0, 200)
  return message === "" ? `name=${name}` : `name=${name} message="${message}"`
}

/** `errorLine` plus `safeDetail`: for steps whose failures are otherwise just "unknown". A `DbError` prints only its code and `what`. */
export function logErrorDetailed(where: string, e: unknown, prefix = "tickets"): void {
  console.error(`${errorLine(where, e, prefix)} ${safeDetail(e)}`)
}
