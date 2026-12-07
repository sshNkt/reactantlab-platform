import type { KaiDeps } from "@/lib/tickets/deps"
import type { RepoRef } from "@/lib/tickets/github"
import type { KaiGithub } from "@/lib/tickets/kai-github"
import { fakeKai, KAI_FILES } from "./kai"
import { repoOf, type Hub } from "./webhook-world"
import type { Side } from "./two-users-world"

/**
 * RL-53: Kai's side of GitHub (the WRITES of the App) with one state per repository of `hub`, so that a PR of Kai lands in the repository it was
 * made for. Every call is journaled as `<method> <owner>/<name>`; the journal of the writes (`writes`) is part of the result of a case, and the
 * harness fails when it names the other student's repository. A call for a repository that is not in the hub throws.
 */
const WRITE_METHODS = ["createBlob", "createTree", "createCommit", "createBranch", "createPull"] as const

export function makeKaiHub(hub: Hub) {
  const kais = { a: fakeKai(hub.repos.a), b: fakeKai(hub.repos.b) }
  const journal: string[] = []
  const writes: string[] = []
  const sideOf = (repo: RepoRef): Side => {
    const full = `${repo.owner}/${repo.name}`
    const side = (["a", "b"] as const).find((s) => repoOf(s).full_name === full)
    if (!side) throw new Error(`Kai stub: unknown repository ${full}`)
    return side
  }
  const log = (method: string, repo: RepoRef) => {
    const line = `${method} ${repo.owner}/${repo.name}`
    journal.push(line)
    if ((WRITE_METHODS as readonly string[]).includes(method)) writes.push(line)
  }
  const github: KaiGithub = {
    getBranchSha: (repo, branch) => (log("getBranchSha", repo), kais[sideOf(repo)].github.getBranchSha(repo, branch)),
    getCommitTree: (repo, sha) => (log("getCommitTree", repo), kais[sideOf(repo)].github.getCommitTree(repo, sha)),
    createBlob: (repo, content) => (log("createBlob", repo), kais[sideOf(repo)].github.createBlob(repo, content)),
    createTree: (repo, base, entries) => (log("createTree", repo), kais[sideOf(repo)].github.createTree(repo, base, entries)),
    createCommit: (repo, input) => (log("createCommit", repo), kais[sideOf(repo)].github.createCommit(repo, input)),
    createBranch: (repo, branch, sha) => (log("createBranch", repo), kais[sideOf(repo)].github.createBranch(repo, branch, sha)),
    findPullByHead: (repo, branch) => (log("findPullByHead", repo), kais[sideOf(repo)].github.findPullByHead(repo, branch)),
    createPull: async (repo, input) => {
      log("createPull", repo)
      const side = sideOf(repo)
      const number = await kais[side].github.createPull(repo, input)
      // the stub of the PR carries a fixed repository id; the PR of Kai lives in the repository of the student
      const pull = hub.repos[side].pulls.get(number)
      if (pull) hub.repos[side].pulls.set(number, { ...pull, headRepoId: hub.repos[side].id, baseRepoId: hub.repos[side].id })
      return number
    },
    identity: (name) => kais.a.github.identity(name),
  }
  const deps: KaiDeps = { github, loadFiles: async () => KAI_FILES, bot: async () => kais.a.deps.bot() }
  return { deps, journal, writes }
}
