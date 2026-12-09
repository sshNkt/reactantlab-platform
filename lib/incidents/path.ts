import { GRADE_WORKFLOW_PATH } from "@/lib/tickets/grade"

/** Runs made by GitHub itself (Dependabot, Pages, CodeQL) have a path that starts like this. */
const GITHUB_RUN_PREFIX = "dynamic/"
const REF_MARK = "@"
const REF_HEADS = "refs/heads/"

/**
 * `ambiguous`: the path may be grade.yml at some ref OR a file that is merely named `grade.yml@<something>`; the rule cannot tell which.
 * It is recorded as a foreign workflow but never takes access away (a notice to the owner only).
 * `check`: the one case the path cannot settle (the suffix is the branch of the run and looks like a workflow file name, e.g. a branch `x.yml`):
 * the caller asks GitHub whether a file with that literal name exists at the commit (`resolveCheckedPath` in incident.ts).
 */
export type RunPathKind = "grade" | "github_run" | "foreign" | "ambiguous" | "check"

const WORKFLOW_FILE_END = /\.ya?ml$/
/** A branch name that may be asked of GitHub as a file name: plain characters only (no `#`, `%`, `?`, `@`, space, non-ASCII: those could change the request). */
const SAFE_FILE_BRANCH = /^[A-Za-z0-9._-]+\.ya?ml$/
const REF_FORM = `${REF_MARK}refs/`

/** What is left of `grade.yml@...` after a known ref was cut off and it is still not grade.yml: a file with a workflow name is foreign, anything else is unclear. */
const leftover = (rest: string): RunPathKind => (WORKFLOW_FILE_END.test(rest) ? "foreign" : "ambiguous")

/**
 * Is this `workflow_run.path` the grade workflow? NOT the rule of the grading (`isGradeWorkflowPath` in lib/tickets/grade.ts accepts only `@refs/` suffixes
 * and is left as it is). https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run (`path`, `head_branch`);
 * the REST example shows the ref after an `@` ("...ci.yml@main"; for a pull request run GitHub adds "@refs/pull/N/merge"). Whether GitHub adds the
 * `@<ref>` to every run (default branch, tags, dispatch) is NOT confirmed: a live check (docs/ops/org-protection.md).
 * A known ref is cut off the end and what is left is compared with the path of grade.yml strictly:
 *  - exactly `.github/workflows/grade.yml`: grade;
 *  - the first `@refs/...` is cut (a ref such as `refs/pull/1/merge`): the rest is grade.yml = grade; anything else (`grade.yml@x.yml@refs/heads/main`) is
 *    a file with a workflow name = foreign, otherwise ambiguous;
 *  - the path ends with `@<headBranch>` (also given as `refs/heads/...`): the rest is grade.yml = grade, except a branch that looks like a workflow file
 *    name (no `/`, ends with .yml/.yaml): `check` when the name has only letters, digits, `.`, `_`, `-` (`grade.yml@x.yml` may also be a real file),
 *    `ambiguous` for any other name (`a#b.yml`, `a%23b.yml`, a space, `@`, non-ASCII: no request to GitHub is made for it); the rest is not grade.yml = foreign/ambiguous as above;
 *  - no known ref: a suffix with a `/` is a ref (a workflow file has no `/`) = grade; a suffix with .yml/.yaml is a file named `grade.yml@...` = foreign;
 *    an empty suffix or any other suffix is ambiguous;
 *  - any other path (`grade.yml.evil.yml`, `evil.yml@refs/heads/main`): foreign.
 */
export function classifyRunPath(path: string, headBranch: string | null = null): RunPathKind {
  if (path.startsWith(GITHUB_RUN_PREFIX)) return "github_run"
  if (path === GRADE_WORKFLOW_PATH) return "grade"
  const head = `${GRADE_WORKFLOW_PATH}${REF_MARK}`
  if (!path.startsWith(head)) return "foreign"
  const refAt = path.indexOf(REF_FORM, GRADE_WORKFLOW_PATH.length)
  if (refAt !== -1) {
    const rest = path.slice(0, refAt)
    return rest === GRADE_WORKFLOW_PATH ? "grade" : leftover(rest)
  }
  const branch = headBranch === null ? "" : headBranch.startsWith(REF_HEADS) ? headBranch.slice(REF_HEADS.length) : headBranch
  const tail = `${REF_MARK}${branch}`
  if (branch !== "" && path.endsWith(tail)) {
    const rest = path.slice(0, path.length - tail.length)
    if (rest !== GRADE_WORKFLOW_PATH) return leftover(rest)
    if (branch.includes("/") || !WORKFLOW_FILE_END.test(branch)) return "grade"
    return SAFE_FILE_BRANCH.test(branch) ? "check" : "ambiguous"
  }
  const suffix = path.slice(head.length)
  if (suffix.includes("/")) return "grade"
  return WORKFLOW_FILE_END.test(suffix) ? "foreign" : "ambiguous"
}
