import type { InstallationClient } from "@/lib/github/server"
import { toRateLimit } from "./errors"
import { GRADED_EVENT, type GradeGithub, type GradeRunInfo, type PullFile, type PullInfo } from "./github"

/** All this module needs from the installation client. */
type Client = Pick<InstallationClient, "request">

const GRADE_WORKFLOW_FILE = "grade.yml"
const ARTIFACT_NAME = "grade-report"
const FILES_PER_PAGE = 100
/** GitHub lists at most 3000 files of a pull request; at the limit we cannot prove the PR is clean. */
const FILES_LIMIT = 3000

const statusOf = (e: unknown): number | undefined =>
  typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : undefined

export type PullData = {
  number: number
  state: string
  merged?: boolean
  merged_at?: string | null
  created_at?: string | null
  updated_at: string
  user?: { id?: number; login?: string } | null
  title: string
  head: { ref: string; sha: string; repo?: { id: number } | null }
  base: { ref: string; repo?: { id: number } | null }
}
export const toPull = (p: PullData): PullInfo => ({
  number: p.number,
  state: p.state === "open" ? "open" : "closed",
  merged: p.merged === true || (p.merged_at ?? null) !== null,
  mergedAt: p.merged_at ?? null,
  title: p.title,
  headRef: p.head.ref,
  headSha: p.head.sha,
  baseRef: p.base.ref,
  headRepoId: p.head.repo?.id ?? null,
  baseRepoId: p.base.repo?.id ?? null,
  createdAt: typeof p.created_at === "string" && Number.isFinite(Date.parse(p.created_at)) ? p.created_at : null,
  updatedAt: p.updated_at,
  author: { id: typeof p.user?.id === "number" ? p.user.id : null, login: typeof p.user?.login === "string" ? p.user.login : null },
})

/**
 * Real implementation on the installation client. Documentation of every call:
 *  - list pull requests: https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
 *  - list pull requests with state=all (reconcile): same page, parameters state, sort, direction, per_page, page
 *  - list branches: https://docs.github.com/en/rest/branches/branches#list-branches (response fields used: name, commit.sha)
 *  - get a branch: https://docs.github.com/en/rest/branches/branches#get-a-branch (permission: Contents, read; field used: commit.sha;
 *    the branch is `{+branch}`: the slash of `kai/cancel-booking` stays a slash, as for refs in ./kai-github.ts)
 *  - get a commit: https://docs.github.com/en/rest/commits/commits#get-a-commit (permission: Contents, read; fields used: author.id, author.login, committer.id, committer.login)
 *  - compare two commits: https://docs.github.com/en/rest/commits/commits#compare-two-commits
 *  - get a pull request: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
 *    (response fields used: number, state, merged, merged_at, created_at, updated_at, title, head.ref, head.sha, head.repo.id, base.ref, base.repo.id)
 *  - list pull requests files: https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files
 *  - list workflow runs for a workflow: https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow
 *  - list workflow run artifacts: https://docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts
 *  - download an artifact: https://docs.github.com/en/rest/actions/artifacts#download-an-artifact
 *  - rate limit (403 / 429 with x-ratelimit-remaining: 0 or retry-after, x-ratelimit-reset):
 *    https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
 *    -> every request below that hits it throws GithubRateLimitError (see ./errors.ts).
 */
export function createGradeGithub(getClient: () => Promise<InstallationClient>, fetchImpl: typeof fetch = fetch): GradeGithub {
  const getGh = async (): Promise<Client> => {
    const client = await getClient()
    const request = (async (...args: Parameters<Client["request"]>) => {
      try {
        return await client.request(...args)
      } catch (e) {
        throw toRateLimit(e) ?? e
      }
    }) as Client["request"]
    return { request }
  }
  return {
    // TODO: only the first page (100 open PRs) is read. A repository with more open PRs is not expected in the beta;
    // page through the list (or use the reconcile's listRecentPulls) before opening beyond it.
    async listOpenPulls(repo, limit) {
      const gh = await getGh()
      const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls", {
        owner: repo.owner,
        repo: repo.name,
        state: "open",
        per_page: 100,
      })
      // PRs from forks (public repositories) are never the user's PRs: the head must be in the base repository.
      return (data as unknown as PullData[])
        .filter((p) => p.head.repo?.id !== undefined && p.head.repo.id === p.base?.repo?.id)
        .map(toPull)
        .slice(0, Math.max(limit, 1))
    },

    async listRecentPulls(repo, maxPages) {
      const gh = await getGh()
      const out: PullInfo[] = []
      for (let page = 1; page <= Math.max(maxPages, 1); page++) {
        // state=all, sort=updated, direction=desc: https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
        const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls", {
          owner: repo.owner,
          repo: repo.name,
          state: "all",
          sort: "updated",
          direction: "desc",
          per_page: 100,
          page,
        })
        const list = data as unknown as PullData[]
        out.push(...list.filter((p) => p.head.repo?.id !== undefined && p.head.repo.id === p.base?.repo?.id).map(toPull))
        if (list.length < 100) break
      }
      return out
    },

    async listBranches(repo, maxPages) {
      const gh = await getGh()
      const out: { name: string; sha: string }[] = []
      for (let page = 1; page <= Math.max(maxPages, 1); page++) {
        // https://docs.github.com/en/rest/branches/branches#list-branches (permission: Contents, read)
        const { data } = await gh.request("GET /repos/{owner}/{repo}/branches", { owner: repo.owner, repo: repo.name, per_page: 100, page })
        // Fields used: name, commit.sha.
        const list = data as unknown as { name: string; commit?: { sha?: string } | null }[]
        for (const b of list) if (typeof b.commit?.sha === "string") out.push({ name: b.name, sha: b.commit.sha })
        if (list.length < 100) break
      }
      return out
    },

    async getBranchSha(repo, branch) {
      const gh = await getGh()
      try {
        const untyped = gh.request as unknown as (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>
        const { data } = await untyped("GET /repos/{owner}/{repo}/branches/{+branch}", { owner: repo.owner, repo: repo.name, branch })
        const sha = (data as { commit?: { sha?: unknown } }).commit?.sha
        return typeof sha === "string" ? sha : null
      } catch (e) {
        if (statusOf(e) === 404) return null
        throw e
      }
    },

    async getCommitAuthors(repo, sha) {
      const gh = await getGh()
      try {
        const { data } = await gh.request("GET /repos/{owner}/{repo}/commits/{ref}", { owner: repo.owner, repo: repo.name, ref: sha, per_page: 1 })
        const who = (u: { id?: number | bigint; login?: string } | null | undefined) => ({ id: typeof u?.id === "number" || typeof u?.id === "bigint" ? Number(u.id) : null, login: typeof u?.login === "string" ? u.login : null })
        return { author: who(data.author), committer: who(data.committer) }
      } catch (e) {
        if (statusOf(e) === 404) return null
        throw e
      }
    },

    async aheadBy(repo, base, head) {
      const gh = await getGh()
      try {
        // https://docs.github.com/en/rest/commits/commits#compare-two-commits (permission: Contents, read); per_page=1: only the counts are used
        const { data } = await gh.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
          owner: repo.owner,
          repo: repo.name,
          basehead: `${base}...${head}`,
          per_page: 1,
        })
        return typeof data.ahead_by === "number" ? data.ahead_by : 0
      } catch (e) {
        if (statusOf(e) === 404) return 0
        throw e
      }
    },

    async rateLimit() {
      const gh = await getGh()
      // https://docs.github.com/en/rest/rate-limit/rate-limit#get-rate-limit-status-for-the-authenticated-user
      // (the page says this endpoint does not count against the REST rate limit); fields used: resources.core.remaining / limit
      const { data } = await gh.request("GET /rate_limit")
      const core = (data as unknown as { resources?: { core?: { remaining?: number; limit?: number } } }).resources?.core
      return typeof core?.remaining === "number" && typeof core.limit === "number" && core.limit > 0 ? { remaining: core.remaining, limit: core.limit } : null
    },

    async getPull(repo, number) {
      const gh = await getGh()
      try {
        const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", { owner: repo.owner, repo: repo.name, pull_number: number })
        return toPull(data as unknown as PullData)
      } catch (e) {
        if (statusOf(e) === 404) return null
        throw e
      }
    },

    async listPullFilePaths(repo, number) {
      const gh = await getGh()
      const paths: string[] = []
      const found: PullFile[] = []
      for (let page = 1; paths.length < FILES_LIMIT; page++) {
        // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files (filename, status, previous_filename, changes, patch)
        const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
          owner: repo.owner,
          repo: repo.name,
          pull_number: number,
          per_page: FILES_PER_PAGE,
          page,
        })
        const files = data as unknown as { filename: string; previous_filename?: string; status?: string; changes?: number; patch?: string }[]
        for (const f of files) {
          paths.push(f.filename)
          // A rename out of tests/ or .github/ changes those files too.
          if (f.previous_filename) paths.push(f.previous_filename)
          found.push({ path: f.filename, previousPath: f.previous_filename ?? null, status: f.status ?? "modified", changes: f.changes ?? 0, patch: typeof f.patch === "string" ? f.patch : null })
        }
        if (files.length < FILES_PER_PAGE) return { paths, files: found, truncated: false }
      }
      return { paths, files: found, truncated: true }
    },

    async listGradeRuns(repo, headSha) {
      const gh = await getGh()
      const { data } = await gh.request("GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs", {
        owner: repo.owner,
        repo: repo.name,
        workflow_id: GRADE_WORKFLOW_FILE,
        head_sha: headSha,
        // event filter: https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow ("event": returns runs triggered by this event)
        event: GRADED_EVENT,
        status: "completed",
        per_page: 10,
      })
      const runs = data.workflow_runs as unknown as {
        id: number
        run_attempt?: number
        head_sha: string
        head_repository?: { id: number } | null
        head_branch?: string | null
        path?: string | null
        event?: string
        status: string | null
        conclusion: string | null
        html_url: string
        updated_at: string
      }[]
      const mapped: GradeRunInfo[] = runs.map((r) => ({
        id: r.id,
        attempt: r.run_attempt ?? 1,
        headSha: r.head_sha,
        headRepoId: r.head_repository?.id ?? null,
        headBranch: r.head_branch ?? null,
        path: r.path ?? null,
        event: r.event,
        conclusion: r.conclusion,
        status: r.status ?? "",
        url: r.html_url,
        completedAt: r.updated_at,
      }))
      return mapped.sort((a, b) => b.id - a.id || b.attempt - a.attempt)
    },

    async downloadGradeArtifact(repo, runId, maxBytes) {
      const gh = await getGh()
      const { data } = await gh.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts", {
        owner: repo.owner,
        repo: repo.name,
        run_id: runId,
        name: ARTIFACT_NAME,
        per_page: 100,
      })
      // Artifact fields (id, name, size_in_bytes, expired, created_at, workflow_run) do not name the attempt, so the newest
      // non-expired artifact is taken and the caller checks run.id and run.attempt inside the report.
      const artifact = (data.artifacts as unknown as { id: number; expired: boolean; size_in_bytes: number; created_at: string | null }[])
        .filter((a) => !a.expired)
        .sort((a, b) => Date.parse(b.created_at ?? "") - Date.parse(a.created_at ?? "") || b.id - a.id)[0]
      if (!artifact || artifact.size_in_bytes > maxBytes) return null

      // The signed link lives one minute: if the storage refuses it, ask for a new one once.
      for (let attempt = 0; attempt < 2; attempt++) {
        const url = await artifactLocation(gh, repo, artifact.id)
        if (!url) return null // 410: expired or deleted
        const res = await fetchImpl(url)
        if (res.ok) return readLimited(res, maxBytes)
      }
      throw new Error("artifact download failed")
    },
  }
}

/** 302 -> Location. `redirect: "manual"` keeps the token away from the storage host and lets us read the header. */
async function artifactLocation(gh: Client, repo: { owner: string; name: string }, artifactId: number): Promise<string | null> {
  try {
    const res = await gh.request("GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format}", {
      owner: repo.owner,
      repo: repo.name,
      artifact_id: artifactId,
      archive_format: "zip",
      request: { redirect: "manual" },
    })
    const location = (res.headers as Record<string, string | undefined>).location
    if (location && new URL(location).protocol === "https:") return location
    throw new Error("artifact download: no https Location header")
  } catch (e) {
    if (statusOf(e) === 410 || statusOf(e) === 404) return null
    throw e
  }
}

/** Reads the body while counting; above the cap the read is aborted and the artifact counts as missing. */
async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) return null
  if (!res.body) return null
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}
