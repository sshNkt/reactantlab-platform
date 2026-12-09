import { GRADE_WORKFLOW_PATH } from "@/lib/tickets/grade"

/** Runs made by GitHub itself (Dependabot, Pages, CodeQL) have a path that starts like this. */
const GITHUB_RUN_PREFIX = "dynamic/"
const REF_MARK = "@"
const REF_HEADS = "refs/heads/"

/**
 * `ambiguous`: the path may be grade.yml at some ref OR a file that is merely named `grade.yml@<something>`; the rule cannot tell which.
 * It is recorded as a foreign workflow but never takes access away (a notice to the owner only).
 */
export type RunPathKind = "grade" | "github_run" | "foreign" | "ambiguous"

/**
 * Is this `workflow_run.path` the grade workflow? NOT the rule of the grading (`isGradeWorkflowPath` in lib/tickets/grade.ts accepts only `@refs/` suffixes
 * and is left as it is). https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (`path`, `head_branch`);
 * the REST example shows the ref after an `@` ("...ci.yml@main"; for a pull request run GitHub adds "@refs/pull/N/merge"). Whether GitHub adds the
 * `@<ref>` to every run (default branch, tags, dispatch) is NOT confirmed: a live check (docs/ops/org-protection.md).
 * The path alone cannot tell "grade.yml at the ref X" from "a file called grade.yml@X", so the suffix is checked against what is known:
 *  - exactly `.github/workflows/grade.yml`: grade;
 *  - `grade.yml@<suffix>` where the suffix holds a `/`: grade (a ref such as `refs/pull/1/merge` or `refs/heads/x`; a workflow file name has no `/`),
 *    unless it holds a second `@`;
 *  - the suffix has no `/` and equals `headBranch` of the run: grade (a branch called `fix.yml` is no file);
 *  - an empty suffix, a second `@`, or a suffix without `/` that is not `headBranch` (also when `headBranch` is unknown): ambiguous;
 *  - any other path (`grade.yml.evil.yml`, `evil.yml@refs/heads/main`): foreign.
 */
export function classifyRunPath(path: string, headBranch: string | null = null): RunPathKind {
  if (path.startsWith(GITHUB_RUN_PREFIX)) return "github_run"
  if (path === GRADE_WORKFLOW_PATH) return "grade"
  const head = `${GRADE_WORKFLOW_PATH}${REF_MARK}`
  if (!path.startsWith(head)) return "foreign"
  const suffix = path.slice(head.length)
  if (suffix === "" || suffix.includes(REF_MARK)) return "ambiguous"
  if (suffix.includes("/")) return "grade"
  const branch = headBranch === null ? null : headBranch.startsWith(REF_HEADS) ? headBranch.slice(REF_HEADS.length) : headBranch
  return branch !== null && branch !== "" && suffix === branch ? "grade" : "ambiguous"
}
