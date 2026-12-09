import { resolveTemplateIds, revokeAndArchive } from "@/lib/account/repo-access"
import type { InstallationClient } from "@/lib/github/server"
import type { AccessRevoker } from "./types"

/**
 * The real revoker: the same `revokeAndArchive` as the account deletion (invitations, then the collaborator access, then the archive;
 * every part is idempotent). The template repositories are never touched (names and GitHub ids are checked there).
 * Outcomes: `done`, or `skipped: not_found` (the repository is gone: nothing to take away); anything else is `refused` with a fixed code and is
 * left for the owner (a name or id that does not match, a foreign owner, a template).
 */
export function createAccessRevoker(getClient: () => Promise<InstallationClient>, getOrg: () => string, templateNames: () => Promise<string[]>): AccessRevoker {
  return {
    async revoke(target, githubId, canUnarchive) {
      const org = getOrg()
      const gh = await getClient()
      const names = await templateNames()
      const templateIds = await resolveTemplateIds(gh, org, names)
      const outcome = await revokeAndArchive({ gh, org, templateRepos: names, templateIds, canUnarchive }, { repo: target.repo, repoId: target.repoId }, githubId)
      if (outcome.status === "done") return { status: "done" }
      if (outcome.status === "skipped") return outcome.code === "not_found" ? { status: "done" } : { status: "refused", code: outcome.code }
      return { status: "refused", code: outcome.code }
    },
  }
}
