import type { RunView } from "@/lib/projects/start-project"

const REPO_FULL_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

/** `https://github.com/<org>/<repo>` for a well-formed repo name, otherwise null. */
export function repoUrlOf(run: RunView | null): string | null {
  return run && REPO_FULL_NAME.test(run.repo) ? `https://github.com/${run.repo}` : null
}
