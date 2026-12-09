import type { InstallationClient } from "@/lib/github/server"
import { toRateLimit } from "@/lib/tickets/errors"
import type { GradeFileGithub } from "./types"

type Client = Pick<InstallationClient, "request">
type Untyped = (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>

const statusOf = (e: unknown): number | undefined =>
  typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : undefined

/** `owner/name` -> parts, null for anything else. */
function split(fullName: string): { owner: string; repo: string } | null {
  const [owner, repo, ...rest] = fullName.split("/")
  return owner && repo && rest.length === 0 ? { owner, repo } : null
}

/**
 * The path of a Contents request, encoded by segments: every segment with `encodeURIComponent`, the slashes stay. The endpoint template `{+path}` of octokit
 * (`@octokit/endpoint`, `encodeReserved`) leaves `#`, `?` and every `%XX` as they are, so a file `grade.yml@a#b.yml` would be asked as `grade.yml@a` (the rest is
 * a URL fragment). After this encoding every `%` is a `%XX` of ours, which `encodeReserved` keeps: the path is encoded exactly once.
 */
export const encodeContentsPath = (path: string): string => path.split("/").map(encodeURIComponent).join("/")

/**
 * Real reads for the comparison of grade.yml (permission Contents: read, which the App has). Documentation:
 *  - get repository content: https://docs.github.com/en/rest/repos/contents#get-repository-content (`path` with its slashes, query `ref` = branch, tag or commit sha;
 *    a file answers an object with `type: "file"` and the git blob `sha`; a directory answers an array; a missing path or ref answers 404)
 *  - rate limit (403 / 429 with x-ratelimit-remaining: 0 or retry-after): https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
 *    -> thrown as GithubRateLimitError (see lib/tickets/errors.ts).
 * A 404 of the content is `null`. Any other error is thrown, a 403 that is not a rate limit included (the caller logs it and goes on).
 */
export function createGradeFileGithub(getClient: () => Promise<InstallationClient>): GradeFileGithub {
  const request = async (route: string, params: Record<string, unknown>): Promise<{ data: unknown }> => {
    const client: Client = await getClient()
    try {
      return await (client.request as unknown as Untyped)(route, params)
    } catch (e) {
      throw toRateLimit(e) ?? e
    }
  }
  return {
    async fileBlobSha(repoFullName, path, ref) {
      const target = split(repoFullName)
      if (target === null) return null
      try {
        // `{+path}`: the slashes of the path stay slashes (as `{+branch}` in lib/tickets/github-api.ts); the segments are encoded by `encodeContentsPath`.
        const { data } = await request("GET /repos/{owner}/{repo}/contents/{+path}", { ...target, path: encodeContentsPath(path), ref })
        const file = data as { type?: unknown; sha?: unknown } | unknown[]
        if (Array.isArray(file) || file.type !== "file") return null
        return typeof file.sha === "string" ? file.sha : null
      } catch (e) {
        if (statusOf(e) === 404) return null
        throw e
      }
    },
  }
}
