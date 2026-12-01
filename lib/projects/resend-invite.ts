import { logError } from "@/lib/tickets/errors"
import { inviteCollaborator, type InstallationClient } from "@/lib/github/server"
import { inviteStatusFromResponse, splitRepo, toRunView, type RunView, type StartStore } from "./start-project"

export type ResendResult = { ok: true; run: RunView } | { ok: false; reason: "forbidden" | "failed" }

export type ResendDeps = {
  store: Pick<StartStore, "getUser" | "getSprint" | "findRun" | "setInviteStatus">
  getGh: () => Promise<InstallationClient>
}

/**
 * Sends a new invitation for the stored repository after the previous one expired or was declined.
 * Same checks as the start (session is verified by the caller; access re-checked here). Safe to repeat:
 * the collaborator PUT creates or refreshes the invitation, and 204 means the user is already in.
 */
export async function resendInvite(userId: string, deps: ResendDeps): Promise<ResendResult> {
  try {
    const user = await deps.store.getUser(userId)
    if (!user || user.access_status !== "active") return { ok: false, reason: "forbidden" }
    const sprint = await deps.store.getSprint()
    const record = sprint ? await deps.store.findRun(userId, sprint.id) : null
    const run = record ? toRunView(record) : null
    const parts = run ? splitRepo(run.repo) : null
    if (!run || !parts) return { ok: false, reason: "failed" }
    // Nothing to resend unless the invite expired; repeated clicks return the current state.
    if (run.invite_status !== "expired") return { ok: true, run }

    const gh = await deps.getGh()
    const invite = await inviteCollaborator(gh, parts[0], parts[1], user.github_login)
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
