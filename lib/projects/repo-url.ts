import type { RunView } from "@/lib/projects/start-project"

const REPO_FULL_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

/** `https://github.com/<org>/<repo>` for a well-formed repo name, otherwise null. */
export function repoUrlFromName(repo: string | null | undefined): string | null {
  return repo && REPO_FULL_NAME.test(repo) ? `https://github.com/${repo}` : null
}

export function repoUrlOf(run: RunView | null): string | null {
  return repoUrlFromName(run?.repo)
}
