import type { InstallationClient } from "@/lib/github/server"
import { toRateLimit } from "./errors"
import type { PullInfo, RepoRef } from "./github"
import { toPull, type PullData } from "./github-api"

type Client = Pick<InstallationClient, "request">

/** One file of Kai's change: path in the student's repository and its text. */
export type KaiFile = { path: string; content: string }
export type KaiIdentity = { name: string; email: string }

/**
 * What the platform writes to the student's repository as Kai (GitHub App installation token). The Git Data API is used, so that the
 * commit has its own author and the branch is created without a working copy. Real implementation: `createKaiGithub`; tests use a stub.
 */
export type KaiGithub = {
  /** Head commit sha of the branch; null if the branch does not exist. */
  getBranchSha(repo: RepoRef, branch: string): Promise<string | null>
  /** Sha of the tree of a commit. */
  getCommitTree(repo: RepoRef, commitSha: string): Promise<string>
  createBlob(repo: RepoRef, content: string): Promise<string>
  /** New tree = `baseTree` with the entries on top (an entry with a path that exists replaces that file). */
  createTree(repo: RepoRef, baseTree: string, entries: { path: string; sha: string }[]): Promise<string>
  /**
   * `date` (ISO 8601, whole seconds) is the author date AND the committer date; author and committer are the same identity. With all
   * inputs equal the commit sha is equal too, so two concurrent attempts create the same commit.
   * https://docs.github.com/en/rest/git/commits#create-a-commit
   */
  createCommit(repo: RepoRef, input: { message: string; tree: string; parent: string; author: KaiIdentity; date: string }): Promise<string>
  /** `exists`: the branch is there already (nothing changed). */
  createBranch(repo: RepoRef, branch: string, sha: string): Promise<"created" | "exists">
  /** Newest PR (any state) whose head is `branch` of this repository; null if there is none. */
  findPullByHead(repo: RepoRef, branch: string): Promise<PullInfo | null>
  /** Opens a PR `head` -> `base`; returns its number. */
  createPull(repo: RepoRef, input: { title: string; body: string; head: string; base: string }): Promise<number>
  /** Name and noreply e-mail of the App bot user, for the author and the committer of the commit. */
  identity(name: string): Promise<KaiIdentity>
}

/** The App bot user: id of `<slug>[bot]` and the slug (the noreply e-mail is `<id>+<slug>[bot]@users.noreply.github.com`). */
export type AppBot = { id: number; slug: string }

const statusOf = (e: unknown): number | undefined =>
  typeof e === "object" && e !== null && "status" in e ? Number((e as { status: unknown }).status) : undefined

/** Noreply e-mail of a GitHub App bot user: https://docs.github.com/en/account-and-profile/reference/email-addresses-reference#about-commit-email-addresses */
export const botEmail = (bot: AppBot): string => `${bot.id}+${bot.slug}[bot]@users.noreply.github.com`

/**
 * Documentation of every call:
 *  - get a reference: https://docs.github.com/en/rest/git/refs#get-a-reference (`{+ref}`: the slash of `heads/kai/cancel-booking` stays a slash)
 *  - get a commit object: https://docs.github.com/en/rest/git/commits#get-a-commit-object (field used: tree.sha)
 *  - create a blob: https://docs.github.com/en/rest/git/blobs#create-a-blob
 *  - create a tree: https://docs.github.com/en/rest/git/trees#create-a-tree (base_tree, tree[]: path, mode 100644, type blob, sha)
 *  - create a commit: https://docs.github.com/en/rest/git/commits#create-a-commit (author and committer: name, email)
 *  - create a reference: https://docs.github.com/en/rest/git/refs#create-a-reference (422 when it exists)
 *  - list pull requests (filter `head=owner:branch`, state=all): https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
 *  - create a pull request: https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request
 * Permissions of the App: Contents read and write, Pull requests read and write.
 * `getBot` reads the App bot user (see ./kai-bot.ts); it is asked only when a commit is made.
 */
export function createKaiGithub(getClient: () => Promise<InstallationClient>, getBot: () => Promise<AppBot>): KaiGithub {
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
  // Routes with `{+ref}` are not in the typed route list of octokit: they go through the untyped signature.
  const untyped = (gh: Client) => gh.request as unknown as (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>
  async function getBranchSha(repo: RepoRef, branch: string): Promise<string | null> {
    const gh = await getGh()
    try {
      const { data } = await untyped(gh)("GET /repos/{owner}/{repo}/git/ref/{+ref}", { owner: repo.owner, repo: repo.name, ref: `heads/${branch}` })
      const sha = (data as { object?: { sha?: unknown } }).object?.sha
      return typeof sha === "string" ? sha : null
    } catch (e) {
      if (statusOf(e) === 404) return null
      throw e
    }
  }
  return {
    getBranchSha,
    async getCommitTree(repo, commitSha) {
      const gh = await getGh()
      const { data } = await gh.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", { owner: repo.owner, repo: repo.name, commit_sha: commitSha })
      return data.tree.sha
    },
    async createBlob(repo, content) {
      const gh = await getGh()
      const { data } = await gh.request("POST /repos/{owner}/{repo}/git/blobs", { owner: repo.owner, repo: repo.name, content, encoding: "utf-8" })
      return data.sha
    },
    async createTree(repo, baseTree, entries) {
      const gh = await getGh()
      const { data } = await gh.request("POST /repos/{owner}/{repo}/git/trees", {
        owner: repo.owner,
        repo: repo.name,
        base_tree: baseTree,
        tree: entries.map((e) => ({ path: e.path, mode: "100644" as const, type: "blob" as const, sha: e.sha })),
      })
      return data.sha
    },
    async createCommit(repo, input) {
      const gh = await getGh()
      const { data } = await gh.request("POST /repos/{owner}/{repo}/git/commits", {
        owner: repo.owner,
        repo: repo.name,
        message: input.message,
        tree: input.tree,
        parents: [input.parent],
        author: { ...input.author, date: input.date },
        committer: { ...input.author, date: input.date },
      })
      return data.sha
    },
    async createBranch(repo, branch, sha) {
      const gh = await getGh()
      try {
        await gh.request("POST /repos/{owner}/{repo}/git/refs", { owner: repo.owner, repo: repo.name, ref: `refs/heads/${branch}`, sha })
        return "created"
      } catch (e) {
        // "Reference already exists": someone (an earlier attempt, the student) made the branch in between.
        if (statusOf(e) === 422 && (await getBranchSha(repo, branch)) !== null) return "exists"
        throw e
      }
    },
    async findPullByHead(repo, branch) {
      const gh = await getGh()
      const { data } = await gh.request("GET /repos/{owner}/{repo}/pulls", {
        owner: repo.owner,
        repo: repo.name,
        head: `${repo.owner}:${branch}`,
        state: "all",
        sort: "created",
        direction: "desc",
        per_page: 10,
      })
      // `head` filters by the branch name; a PR from a fork with the same branch name has another head repository.
      const own = (data as unknown as PullData[]).filter((p) => p.head.ref === branch && p.head.repo?.id !== undefined && p.head.repo.id === p.base?.repo?.id)
      return own[0] ? toPull(own[0]) : null
    },
    async createPull(repo, input) {
      const gh = await getGh()
      const { data } = await gh.request("POST /repos/{owner}/{repo}/pulls", { owner: repo.owner, repo: repo.name, title: input.title, body: input.body, head: input.head, base: input.base })
      return data.number
    },
    async identity(name) {
      return { name, email: botEmail(await getBot()) }
    },
  }
}
