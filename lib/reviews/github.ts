import "server-only"
import type { InstallationClient } from "@/lib/github/server"
import { toRateLimit } from "@/lib/tickets/errors"
import { REAL_SHA } from "@/lib/tickets/handle-event"
import { createGradeGithub } from "@/lib/tickets/github-api"
import { REVIEW_LIST_PAGES } from "./config"
import type { ReviewGithub } from "./types"

type Client = Pick<InstallationClient, "request">

const statusOf = (e: unknown): number | undefined =>
  typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : undefined

/**
 * Real implementation on the installation client. Documentation of every call:
 *  - get a pull request, with the diff media type (`application/vnd.github.diff`): https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
 *    (the "Diff" media type of that page; the response is the diff text. A diff that is too large is refused by GitHub with 406: treated as too_large)
 *  - list reviews for a pull request: https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request (fields used: id, state, commit_id, user.id)
 *  - create a review for a pull request: https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request (event APPROVE, commit_id, body)
 * Rate limits: every request that hits one throws GithubRateLimitError (see lib/tickets/errors.ts).
 */
export function createReviewGithub(getClient: () => Promise<InstallationClient>): ReviewGithub {
  const grade = createGradeGithub(getClient)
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
    getPull: (repo, number) => grade.getPull(repo, number),

    async getDiff(repo, number, maxBytes) {
      const gh = await getGh()
      try {
        const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
          owner: repo.owner,
          repo: repo.name,
          pull_number: number,
          headers: { accept: "application/vnd.github.diff" },
        })
        const text = typeof data === "string" ? data : ""
        return Buffer.byteLength(text, "utf8") > maxBytes ? { kind: "too_large" } : { kind: "ok", text }
      } catch (e) {
        if (statusOf(e) === 406) return { kind: "too_large" }
        throw e
      }
    },

    async listReviews(repo, number) {
      const gh = await getGh()
      const out: { id: number; state: string; commitId: string | null; authorId: number | null }[] = []
      for (let page = 1; page <= REVIEW_LIST_PAGES; page++) {
        const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
          owner: repo.owner,
          repo: repo.name,
          pull_number: number,
          per_page: 100,
          page,
        })
        for (const r of data) out.push({ id: Number(r.id), state: r.state, commitId: r.commit_id ?? null, authorId: r.user?.id === undefined ? null : Number(r.user.id) })
        if (data.length < 100) break
      }
      return out
    },

    async approve(repo, number, commitId, body) {
      // Never without commit_id: the approve belongs to the commit that was checked. No request for a bad sha.
      if (typeof commitId !== "string" || !REAL_SHA.test(commitId)) throw new Error("approve: commit_id is not a valid sha")
      const gh = await getGh()
      const { data } = await gh.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
        owner: repo.owner,
        repo: repo.name,
        pull_number: number,
        commit_id: commitId,
        event: "APPROVE",
        ...(body ? { body } : {}),
      })
      return Number(data.id)
    },
  }
}
