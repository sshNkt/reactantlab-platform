import { GRADE_WORKFLOW_PATH } from "@/lib/tickets/grade"

/** Runs made by GitHub itself (Dependabot, Pages, CodeQL) have a path that starts like this. */
const GITHUB_RUN_PREFIX = "dynamic/"
const REF_MARK = "@"
/** GitHub recognises a workflow file only with one of these extensions (https://docs.github.com/en/actions/using-workflows/about-workflows#create-an-example-workflow). */
const WORKFLOW_EXTENSION = /\.ya?ml$/i

export type RunPathKind = "grade" | "github_run" | "foreign"

/**
 * Is this `workflow_run.path` the grade workflow? NOT the rule of the grading (`isGradeWorkflowPath` in lib/tickets/grade.ts accepts only `@refs/` suffixes
 * and is left as it is): here a wider rule keeps a run of the student's own grade.yml (`@main`) from being taken for a foreign workflow. https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (`path`);
 * the REST example shows the ref after an `@` ("...ci.yml@main"; for a pull request run GitHub adds "@refs/pull/N/merge").
 * The path alone cannot tell "grade.yml at the ref X" from "a file called grade.yml@X", so the rule uses what a workflow file can be:
 *  - exactly `.github/workflows/grade.yml`: yes;
 *  - `grade.yml@<suffix>` where the suffix holds a `/`: yes, it is a ref (a workflow file lies directly in `.github/workflows`, its name has no `/`);
 *  - the suffix has no `/` and does not end in `.yml`/`.yaml`: yes, a ref too (such a file would not be a workflow at all);
 *  - the suffix has no `/` and ends in `.yml`/`.yaml` (`grade.yml@x.yml`): NOT grade. It is a file of that name, or a branch of that name:
 *    treating it as another workflow is the safe side (a file cannot pass for the grade workflow, a rare branch name is only a notice).
 */
export function isGradeRunPath(path: string): boolean {
  if (path === GRADE_WORKFLOW_PATH) return true
  const head = `${GRADE_WORKFLOW_PATH}${REF_MARK}`
  if (!path.startsWith(head)) return false
  const suffix = path.slice(head.length)
  if (suffix === "") return false
  return suffix.includes("/") || !WORKFLOW_EXTENSION.test(suffix)
}

export function classifyRunPath(path: string): RunPathKind {
  if (path.startsWith(GITHUB_RUN_PREFIX)) return "github_run"
  return isGradeRunPath(path) ? "grade" : "foreign"
}
