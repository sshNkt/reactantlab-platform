import { DEFAULT_BRANCH } from "@/lib/tickets/github"
import { GRADE_WORKFLOW_PATH } from "@/lib/tickets/grade"
import type { GradeFileGithub } from "./types"

/** How many commits of `main` that changed grade.yml are looked at to find an older version of the file (only when the file differs from the current one). */
export const GRADE_HISTORY_DEPTH = 10

export type GradeFileState =
  /** The file at the run's commit is the current one of main, or a version that main had before (an old branch after the template was updated). */
  | "same"
  /** The file differs from the current one and from every version in the looked-at history. */
  | "changed"
  /** Cannot tell (a file or ref was not found): never an incident. */
  | "unknown"

/**
 * Compares grade.yml at the commit of a run with grade.yml on main of the same repository, by the git blob sha of the file (the sha is a hash of the
 * content, so equal sha = equal content): https://docs.github.com/en/rest/repos/contents#get-repository-content (field `sha`, Contents: read).
 * Not equal: the versions that main had before are read (list commits with `path`, https://docs.github.com/en/rest/commits/commits#list-commits ;
 * at most GRADE_HISTORY_DEPTH commits, one Contents call each) and the commit's file counts as unchanged if it equals one of them.
 * A 404 (no file at the commit, no file on main, no such commit) is "unknown", not a difference. Other errors are thrown to the caller.
 */
export async function compareGradeFile(gh: GradeFileGithub, repoFullName: string, headSha: string): Promise<GradeFileState> {
  const [atHead, onMain] = [await gh.fileBlobSha(repoFullName, GRADE_WORKFLOW_PATH, headSha), await gh.fileBlobSha(repoFullName, GRADE_WORKFLOW_PATH, DEFAULT_BRANCH)]
  if (atHead === null || onMain === null) return "unknown"
  if (atHead === onMain) return "same"
  const commits = await gh.fileCommits(repoFullName, GRADE_WORKFLOW_PATH, DEFAULT_BRANCH, GRADE_HISTORY_DEPTH)
  // The newest commit of the list is the current version of main (already compared): the older ones are read.
  for (const sha of commits.slice(1)) {
    const before = await gh.fileBlobSha(repoFullName, GRADE_WORKFLOW_PATH, sha)
    if (before === atHead) return "same"
  }
  return "changed"
}
