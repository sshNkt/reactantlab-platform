import type { IncidentKind, NotifyContext } from "./types"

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

/**
 * The text for the owner (plain text, no parse_mode: nothing needs escaping). The owner decided what it holds (RL-17, 8a):
 * kind, GitHub login, repository link, run link, workflow path, whether the student started it from their own repository.
 */
export function buildIncidentMessage(c: NotifyContext): string {
  // The login and the repository name come from our database (GitHub allows no line breaks in them); the same cleaning is a second guard.
  const login = cleanValue(c.login, LOGIN_MAX, false)
  const repo = c.repo ? cleanValue(c.repo, REPO_MAX, false) : null
  const repoUrl = repo ? `https://github.com/${repo}` : null
  const path = c.path === null ? "(blanked)" : cleanValue(c.path, PATH_MAX, true)
  const event = c.event ? ` (event: ${cleanValue(c.event, EVENT_MAX, true)})` : ""
  return [
    "ReactantLab: workflow incident",
    `Kind: ${KIND_TEXT[c.kind]}`,
    `Student: ${login}`,
    repoUrl ? `Repository: ${repoUrl}` : `Repository id: ${c.repo_id}`,
    repoUrl ? `Run: ${repoUrl}/actions/runs/${c.run_id}` : `Run id: ${c.run_id}`,
    `Workflow: ${path}${event}`,
    `Started by the student from their own repository: ${c.by_student ? "yes" : "no"}`,
    "Access was NOT revoked automatically (that comes in a later change). Cancel the run and decide by hand: docs/ops/org-protection.md",
  ].join("\n")
}
