import { vi } from "vitest"
import type { KaiDeps } from "@/lib/tickets/deps"
import type { PullInfo } from "@/lib/tickets/github"
import type { KaiFile, KaiGithub } from "@/lib/tickets/kai-github"
import { AUTO_TIME, REPO_ID } from "./ticket-world"

export const MAIN_SHA = "a1".repeat(20)
export const BOT = { id: 123456, slug: "reactantlab-test" }
/** `author` of a PR opened by our App, as GitHub returns it. */
export const BOT_AUTHOR = { id: BOT.id, login: `${BOT.slug}[bot]` }
export const BOT_EMAIL = "123456+reactantlab-test[bot]@users.noreply.github.com"
export const KAI_FILES: KaiFile[] = ["a/one.ts", "b/two.ts", "c/three.ts", "d/four.ts"].map((path) => ({ path, content: `// ${path}\n` }))

type World = { pulls: Map<number, PullInfo>; branches: Map<string, number>; branchShas: Map<string, string> }

/** Kai's side of GitHub, in memory: refs, commits and PRs live in the world's maps, every call is logged in `calls`. */
export function fakeKai(w: World, opts: { first?: number } = {}) {
  const calls: string[] = []
  const commits: { message: string; tree: string; parent: string; author: { name: string; email: string }; date: string }[] = []
  const trees: { base: string; entries: { path: string; sha: string }[] }[] = []
  const created: { title: string; body: string; head: string; base: string }[] = []
  const fail: { at: string | null } = { at: null }
  let seq = 0
  let next = opts.first ?? 50
  const step = (name: string) => {
    calls.push(name)
    if (fail.at === name) throw Object.assign(new Error("boom at https://api.github.com/repos/o/r?access_token=abc123 with Bearer abc.def and ghs_ABC123"), { status: 500 })
  }
  const github: KaiGithub = {
    getBranchSha: vi.fn(async (_repo, branch) => {
      step("getBranchSha")
      if (branch === "main") return MAIN_SHA
      return w.branchShas.get(branch) ?? (w.branches.has(branch) ? `head-of-${branch}` : null)
    }),
    getCommitTree: vi.fn(async (_repo, sha) => {
      step("getCommitTree")
      return `tree-of-${sha}`
    }),
    createBlob: vi.fn(async () => {
      step("createBlob")
      return `blob-${++seq}`
    }),
    createTree: vi.fn(async (_repo, base, entries) => {
      step("createTree")
      trees.push({ base, entries })
      return "tree-new"
    }),
    createCommit: vi.fn(async (_repo, input) => {
      step("createCommit")
      commits.push(input)
      return "c0".repeat(20)
    }),
    createBranch: vi.fn(async (_repo, branch, sha) => {
      step("createBranch")
      w.branches.set(branch, 1)
      w.branchShas.set(branch, sha)
      return "created" as const
    }),
    findPullByHead: vi.fn(async (_repo, branch) => {
      step("findPullByHead")
      return [...w.pulls.values()].filter((p) => p.headRef === branch).sort((a, b) => b.number - a.number)[0] ?? null
    }),
    createPull: vi.fn(async (_repo, input) => {
      step("createPull")
      created.push(input)
      const number = next++
      w.pulls.set(number, {
        number, state: "open", merged: false, mergedAt: null, title: input.title, headRef: input.head, headSha: w.branchShas.get(input.head) ?? "", baseRef: input.base,
        headRepoId: REPO_ID, baseRepoId: REPO_ID, createdAt: "2027-01-11T15:00:00Z", updatedAt: AUTO_TIME, author: BOT_AUTHOR,
      })
      return number
    }),
    identity: vi.fn(async (name) => ({ name, email: BOT_EMAIL })),
  }
  const deps: KaiDeps = { github, loadFiles: async () => KAI_FILES, bot: async () => BOT }
  return { deps, github, calls, commits, trees, created, fail }
}
