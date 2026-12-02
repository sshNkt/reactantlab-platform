import type { ExpectedRevision } from "./types"

export type RepoRef = { owner: string; name: string }

/** Who opened a PR or sent an event: the GitHub user `id` and `login` (null when GitHub did not say). */
export type PullAuthor = { id: number | null; login: string | null }

export type PullInfo = {
  number: number
  state: "open" | "closed"
  merged: boolean
  mergedAt: string | null
  title: string
  headRef: string
  headSha: string
  /** Base branch of the PR (`base.ref`); only a PR into `main` is linked to a ticket. */
  baseRef: string
  /** Id of the repository the head branch lives in; null if it was deleted. Differs from the base repository for fork PRs. */
  headRepoId: number | null
  /** Id of the base repository (`base.repo.id`); null if GitHub did not return it (then the PR is not treated as own). With `headRepoId` it tells a fork PR from an own one. */
  baseRepoId: number | null
  /** `created_at` of the PR (https://docs.github.com/en/rest/pulls/pulls#list-pull-requests); null if GitHub did not return a valid one. Used only by the "only open PR" rule. */
  createdAt: string | null
  /** Author of the PR (`user.id`, `user.login`, https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request). Kai's PR is the one whose author is OUR App's bot user (see ./kai-author.ts); another bot's PR is an ordinary one. */
  author?: PullAuthor
  /** `updated_at` of the PR: orders snapshots of one PR (https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request). Resolution: one second. */
  updatedAt: string
  /** Set by `withFreshPull` on a snapshot read again after a same-time conflict (see `LinkPrInput.expectedRevision`). Never comes from GitHub. */
  expectedRevision?: ExpectedRevision
}

export type GradeRunInfo = {
  id: number
  attempt: number
  headSha: string
  headRepoId: number | null
  /** `head_branch` of the run (https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow); null if GitHub did not return it. */
  headBranch: string | null
  /** `path` of the workflow file of the run (same page), e.g. ".github/workflows/grade.yml" (a ref suffix "@refs/..." is possible). */
  path: string | null
  /** Event that started the run (`pull_request`, `push`, ...). Only `pull_request` runs are graded. */
  event?: string
  /** completed + conclusion; null while the run is not finished. */
  conclusion: string | null
  status: string
  url: string | null
  completedAt: string | null
}

/**
 * What the ticket loop needs from GitHub. The real implementation is ./github-api.ts (installation token);
 * tests use a stub. Every method names its documentation page there.
 */
export type GradeGithub = {
  /** Open pull requests whose head is in the same repository (fork PRs are left out), at most `limit`. */
  listOpenPulls(repo: RepoRef, limit: number): Promise<PullInfo[]>
  /**
   * Pull requests of any state (open, closed, merged) whose head is in the same repository, newest update first,
   * at most `maxPages` pages of 100. Used by the reconcile to find a PR whose events were lost.
   */
  listRecentPulls(repo: RepoRef, maxPages: number): Promise<PullInfo[]>
  /** Branches of the repository with their head commit sha (`name`, `commit.sha`; first `maxPages` pages of 100). */
  listBranches(repo: RepoRef, maxPages: number): Promise<{ name: string; sha: string }[]>
  /**
   * RL-25: head sha of one branch (get a branch); null if the branch does not exist (404). Used by the push webhook as a SIGNAL read:
   * the sha written to the record is what GitHub says now, not the one in the payload.
   */
  getBranchSha(repo: RepoRef, branch: string): Promise<string | null>
  /**
   * RL-25: author and committer of a commit (get a commit: `author`, `committer`, the GitHub users behind the commit e-mails; both
   * `{id: null, login: null}` when GitHub links no user). Null if the commit does not exist. Used to tell Kai's commit from the student's.
   */
  getCommitAuthors(repo: RepoRef, sha: string): Promise<{ author: PullAuthor; committer: PullAuthor } | null>
  /** Number of commits of `head` that are not in `base` (compare `base...head`); 0 if the branch does not exist. */
  aheadBy(repo: RepoRef, base: string, head: string): Promise<number>
  /** REST core rate limit of the token (`resources.core`); null if it could not be read. Does not count against the limit. */
  rateLimit(): Promise<{ remaining: number; limit: number } | null>
  getPull(repo: RepoRef, number: number): Promise<PullInfo | null>
  /**
   * Changed files of a PR, one request for every check of the diff (List pull request files,
   * https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files): `paths` = every path (for renames both the new and the previous one),
   * `files` = the files with `status`, `previous_filename`, `changes` and `patch` (RL-30: secrets in added lines, files outside the ticket).
   * `truncated`: the PR has more files than the platform reads (the list is not complete).
   */
  listPullFilePaths(repo: RepoRef, number: number): Promise<PullFiles>
  /** Newest-first completed runs of grade.yml for a commit. */
  listGradeRuns(repo: RepoRef, headSha: string): Promise<GradeRunInfo[]>
  /** Zip bytes of the `grade-report` artifact of a run; null if there is none, it expired, or it is above the size cap. */
  downloadGradeArtifact(repo: RepoRef, runId: number, maxBytes: number): Promise<Uint8Array | null>
}

/** One entry of "List pull request files". `patch` is null for a binary or a too large diff (GitHub omits it). Never log `patch`. */
export type PullFile = { path: string; previousPath: string | null; status: string; changes: number; patch: string | null }
export type PullFiles = { paths: string[]; files: PullFile[]; truncated: boolean }

export function splitRepoName(full: string | null | undefined): RepoRef | null {
  const [owner, name, ...rest] = (full ?? "").split("/")
  return owner && name && rest.length === 0 ? { owner, name } : null
}

/** The branch the template repository is created with and student work is compared against (protected, see tests/protect-main). */
export const DEFAULT_BRANCH = "main"

/**
 * Only runs started by a pull request are graded: on `push` the template does not restore the tests from the base branch,
 * so a push run could grade tests the student changed.
 */
export const GRADED_EVENT = "pull_request"
