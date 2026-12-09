import { resolveTemplateIds, revokeAndArchive } from "@/lib/account/repo-access"
import { logError } from "@/lib/tickets/errors"
import { inviteCollaborator, type InstallationClient } from "@/lib/github/server"
import { isUserLive, inviteStatusFromResponse, splitRepo, toRunView, type RunView, type StartStore } from "./start-project"

export type ResendResult = { ok: true; run: RunView } | { ok: false; reason: "forbidden" | "failed" }

export type ResendDeps = {
  store: Pick<StartStore, "getUser" | "getSprint" | "findRun" | "setInviteStatus" | "hasRevokedAccess">
  getGh: () => Promise<InstallationClient>
  /** GITHUB_ORG: needed to take access away again when the user was deleted meanwhile (RL-16). */
  org?: string
}

async function compensate(deps: ResendDeps, user: { github_id?: number }, repo: string, repoId: number, gh: InstallationClient): Promise<void> {
  const sprint = await deps.store.getSprint()
  if (!sprint || !deps.org || typeof user.github_id !== "number") return
  try {
    const templateIds = await resolveTemplateIds(gh, deps.org, [sprint.templateRepo])
    await revokeAndArchive({ gh, org: deps.org, templateRepos: [sprint.templateRepo], templateIds }, { repo, repoId }, user.github_id)
  } catch (error) {
    logError("resend invite compensation failed", error, "projects")
  }
}

/**
 * Sends a new invitation for the stored repository after the previous one expired or was declined.
 * Same checks as the start (session is verified by the caller; access re-checked here). Safe to repeat:
 * the collaborator PUT creates or refreshes the invitation, and 204 means the user is already in.
 */
export async function resendInvite(userId: string, deps: ResendDeps): Promise<ResendResult> {
  try {
    const user = await deps.store.getUser(userId)
    if (!user || user.access_status !== "active" || user.deletion_started_at) return { ok: false, reason: "forbidden" }
    // RL-17: access was taken away (workflow incident): the repository is archived, nobody is invited again.
    if (await deps.store.hasRevokedAccess(userId)) return { ok: false, reason: "forbidden" }
    const sprint = await deps.store.getSprint()
    const record = sprint ? await deps.store.findRun(userId, sprint.id) : null
    const run = record ? toRunView(record) : null
    const parts = run ? splitRepo(run.repo) : null
    if (!run || !parts) return { ok: false, reason: "failed" }
    // Nothing to resend unless the invite expired; repeated clicks return the current state.
    if (run.invite_status !== "expired") return { ok: true, run }

    const gh = await deps.getGh()
    // RL-16: re-read right before the PUT; the deletion may have started meanwhile.
    if (!(await isUserLive(deps.store, userId))) return { ok: false, reason: "forbidden" }
    const invite = await inviteCollaborator(gh, parts[0], parts[1], user.github_login)
    // ... and after it: an invitation that raced with the deletion is taken back (the deletion's own last pass also does it).
    if (!(await isUserLive(deps.store, userId).catch(() => true))) {
      await compensate(deps, user, run.repo, run.repo_id, gh)
      return { ok: false, reason: "forbidden" }
    }
    // Whether the PUT refreshes an already existing expired invitation is not confirmed by the docs:
    // any answer other than 201 / 204 is an error here (logged below), and the state stays "expired".
    const status = inviteStatusFromResponse(invite.httpStatus)
    const invitedAt = new Date().toISOString()
    await deps.store.setInviteStatus(userId, run.repo_id, status, { invitedAt })
    return { ok: true, run: { ...run, invite_status: status, invited_at: invitedAt } }
  } catch (error) {
    logError("resend invite failed", error, "projects")
    return { ok: false, reason: "failed" }
  }
}
