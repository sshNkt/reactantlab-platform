import type { IncidentKind, NotifyContext } from "./types"

const KIND_TEXT: Record<IncidentKind, string> = {
  foreign_workflow: "another workflow file ran in a student repository",
  github_run: "a run made by GitHub itself (notice only)",
  modified_grade: "grade.yml differs from main",
}

/**
 * The text for the owner (plain text, no parse_mode: nothing needs escaping). The owner decided what it holds (RL-17, 8a):
 * kind, GitHub login, repository link, run link, workflow path, whether the student started it from their own repository.
 */
export function buildIncidentMessage(c: NotifyContext): string {
  const repoUrl = c.repo ? `https://github.com/${c.repo}` : null
  return [
    "ReactantLab: workflow incident",
    `Kind: ${KIND_TEXT[c.kind]}`,
    `Student: ${c.login}`,
    repoUrl ? `Repository: ${repoUrl}` : `Repository id: ${c.repo_id}`,
    repoUrl ? `Run: ${repoUrl}/actions/runs/${c.run_id}` : `Run id: ${c.run_id}`,
    `Workflow: ${c.path ?? "(blanked)"}${c.event ? ` (event: ${c.event})` : ""}`,
    `Started by the student from their own repository: ${c.by_student ? "yes" : "no"}`,
    "Access was NOT revoked automatically (that comes in a later change). Cancel the run and decide by hand: docs/ops/org-protection.md",
  ].join("\n")
}
