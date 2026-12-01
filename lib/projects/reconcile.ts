import { logError } from "@/lib/tickets/errors"
import { getInviteState, type InstallationClient } from "@/lib/github/server"
import { splitRepo, type InviteStatus, type RunView } from "./start-project"

const RECONCILE_TIMEOUT_MS = 5000
/** No "expired" verdict from an empty list this soon after an invite was sent (GitHub may lag). */
export const EXPIRED_GRACE_MS = 10 * 60 * 1000
/** /app does not ask GitHub about a pending invite more often than this. */
export const CHECK_THROTTLE_MS = 30 * 1000

export type ReconcileDeps = {
  getGh: () => Promise<InstallationClient>
  setStatus: (status: InviteStatus) => Promise<void>
  markChecked: (at: string) => Promise<void>
  /** Called once the invite is found accepted, before the status is stored ("You joined <repo>", idempotent). A failure keeps the invite pending, so the next check retries. */
  onAccepted?: () => Promise<void>
  now?: () => number
  timeoutMs?: number
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("GitHub check timed out")), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function within(iso: string | null, ms: number, now: number): boolean {
  const at = iso ? Date.parse(iso) : NaN
  return Number.isFinite(at) && now - at < ms
}

/**
 * Safety net for a missed `member` webhook, and the source of the "expired" state. Only for pending runs;
 * GitHub is asked at most once per CHECK_THROTTLE_MS. The invitee is matched by GitHub id.
 *   collaborator -> accepted; invitation listed with expired=true -> expired;
 *   invitation listed otherwise -> pending; not listed and not a collaborator -> expired,
 *   but not within EXPIRED_GRACE_MS after the invite was sent.
 * Any failure keeps the stored status; the page never breaks.
 */
export async function reconcileInvite(
  run: RunView,
  invitee: { id: number; login: string },
  deps: ReconcileDeps,
): Promise<InviteStatus> {
  if (run.invite_status !== "pending") return run.invite_status
  const now = deps.now?.() ?? Date.now()
  if (within(run.invite_checked_at, CHECK_THROTTLE_MS, now)) return run.invite_status
  try {
    const parts = splitRepo(run.repo)
    if (!parts) return run.invite_status
    const check = async () => getInviteState(await deps.getGh(), parts[0], parts[1], invitee)
    const { state } = await withTimeout(check(), deps.timeoutMs ?? RECONCILE_TIMEOUT_MS)

    let next: InviteStatus = "pending"
    if (state === "accepted") next = "accepted"
    else if (state === "expired") next = "expired"
    else if (state === "none" && !within(run.invited_at, EXPIRED_GRACE_MS, now)) next = "expired"

    if (next === "pending") await deps.markChecked(new Date(now).toISOString())
    else {
      if (next === "accepted") await deps.onAccepted?.()
      await deps.setStatus(next)
    }
    return next
  } catch (error) {
    logError("invite reconcile failed", error, "projects")
    return run.invite_status
  }
}
