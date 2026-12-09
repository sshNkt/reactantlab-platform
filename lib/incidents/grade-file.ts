import { DEFAULT_BRANCH } from "@/lib/tickets/github"
import { GRADE_WORKFLOW_PATH } from "@/lib/tickets/grade"
import type { GradeFileGithub } from "./types"

export type GradeFileState =
  /** The file at the run's commit is the current one of main. */
  | "same"
  /** The file differs from the current one of main (any difference is a violation: there is no look at older versions of main). */
  | "changed"
  /** Cannot tell (a file or ref was not found): never an incident. */
  | "unknown"

/**
 * Compares grade.yml at the commit of a run with grade.yml on main of the same repository, by the git blob sha of the file (the sha is a hash of the
 * content, so equal sha = equal content): https://docs.github.com/en/rest/repos/contents#get-repository-content (field `sha`, Contents: read).
 * Any difference is "changed". A branch made before the template was updated therefore counts as changed (the platform does not deliver template
 * updates to students now; see docs/ops/org-protection.md). A 404 (no file at the commit, no file on main, no such commit) is "unknown", not a
 * difference. Other errors are thrown to the caller.
 * For a run from a fork `repoFullName` is still the BASE repository: the commit of a fork is read through the base repository's Contents API
 * (`ref` = the sha); whether GitHub finds a fork commit there is not confirmed (a live check, see the document); a 404 is "unknown".
 */
export async function compareGradeFile(gh: GradeFileGithub, repoFullName: string, headSha: string): Promise<GradeFileState> {
  const [atHead, onMain] = [await gh.fileBlobSha(repoFullName, GRADE_WORKFLOW_PATH, headSha), await gh.fileBlobSha(repoFullName, GRADE_WORKFLOW_PATH, DEFAULT_BRANCH)]
  if (atHead === null || onMain === null) return "unknown"
  return atHead === onMain ? "same" : "changed"
}
