import { isRevokable, type IncidentKind, type NotifyContext } from "./types"

const KIND_TEXT: Record<IncidentKind, string> = {
  foreign_workflow: "another workflow file ran in a student repository",
  github_run: "a run made by GitHub itself (notice only)",
  modified_grade: "grade.yml differs from main",
}

const PATH_MAX = 120
const EVENT_MAX = 40
const LOGIN_MAX = 60
const REPO_MAX = 140
const CUT_MARK = "[cut]"

/**
 * A value that an author of a run controls (the workflow path, the event name) or that must not break the lines of the message:
 * only letters, digits and `._/@-` stay, everything else (line breaks, spaces, `:`, quotes) becomes `_`; the length is limited.
 * With `defang` the characters that make Telegram build links or mentions are written so that it does not: `.` as `[.]` (a name like
 * `evil.example` is no longer a domain) and `@` as `(at)` (no mention). Exported for the tests.
 */
export function cleanValue(raw: string, max: number, defang: boolean): string {
  const cut = raw.length > max
  let out = raw.slice(0, max).replace(/[^A-Za-z0-9._/@-]/g, "_")
  if (defang) out = out.replace(/\./g, "[.]").replace(/@/g, "(at)")
  return cut ? `${out}${CUT_MARK}` : out
}

/** The line about access: what really happened, never a promise. */
function accessLine(c: NotifyContext, accessConfigured: boolean): string {
  if (c.revoked) return "Access: REVOKED. The student's access was removed and the repository is archived."
  if (c.kind === "github_run") return "Access: not touched (a run made by GitHub itself, notice only)."
  if (!isRevokable(c)) return "Access: not touched (not a run the student started from their own repository). Decide by hand."
  if (!accessConfigured) return "Access: NOT revoked (automatic revoking is not available in this environment). Decide by hand."
  return "Access: NOT revoked yet (GitHub is paused or the call failed). The cron retries; a second message follows when it is done."
}

export const LAST_MESSAGE_LINE = "This is the last message for this repository in this hour: further ones are suppressed until the hour ends. The runs are still recorded."

/**
 * The text for the owner (plain text, no parse_mode: nothing needs escaping). The owner decided what it holds (RL-17, 8a):
 * kind, GitHub login, repository link, run link, workflow path, whether the student started it from their own repository, what happened to the
 * access. `last`: this is the third (last) message of the hour for the repository, the next ones are suppressed.
 */
export function buildIncidentMessage(c: NotifyContext, opts: { last?: boolean; accessConfigured?: boolean } = {}): string {
  // The login and the repository name come from our database (GitHub allows no line breaks in them); the same cleaning is a second guard.
  const login = cleanValue(c.login, LOGIN_MAX, false)
  const repo = c.repo ? cleanValue(c.repo, REPO_MAX, false) : null
  const repoUrl = repo ? `https://github.com/${repo}` : null
  const path = c.path === null ? "(blanked)" : cleanValue(c.path, PATH_MAX, true)
  const event = c.event ? ` (event: ${cleanValue(c.event, EVENT_MAX, true)})` : ""
  const lines = [
    "ReactantLab: workflow incident",
    `Kind: ${KIND_TEXT[c.kind]}`,
    `Student: ${login}`,
    repoUrl ? `Repository: ${repoUrl}` : `Repository id: ${c.repo_id}`,
    repoUrl ? `Run: ${repoUrl}/actions/runs/${c.run_id}` : `Run id: ${c.run_id}`,
    `Workflow: ${path}${event}`,
    `Started by the student from their own repository: ${c.by_student ? "yes" : "no"}`,
    accessLine(c, opts.accessConfigured ?? true),
    "A run in progress is not cancelled (the App cannot): cancel it by hand. Details: docs/ops/org-protection.md",
  ]
  if (opts.last) lines.push(LAST_MESSAGE_LINE)
  return lines.join("\n")
}

/** The short message of a revoke that the incident message did not carry (done later, or the incident has no message of its own). Login and link only. */
export function buildRevokedMessage(c: Pick<NotifyContext, "login" | "repo" | "repo_id">): string {
  const login = cleanValue(c.login, LOGIN_MAX, false)
  const repo = c.repo ? cleanValue(c.repo, REPO_MAX, false) : null
  return [
    "ReactantLab: access revoked",
    `Student: ${login}`,
    repo ? `Repository: https://github.com/${repo}` : `Repository id: ${c.repo_id}`,
    "Access: REVOKED. The repository is archived.",
  ].join("\n")
}
