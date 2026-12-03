import { handleTicketEvent, recordJoined } from "@/lib/tickets/handle-event"
import type { TicketDeps } from "@/lib/tickets/deps"
import { codeText } from "@/lib/tickets/errors"
import { HANDLED_EVENTS, PayloadTooLargeError, isValidSignature, readBodyLimited } from "./webhook"

export type StoredEvent = {
  delivery_id: string
  event: string
  action: string | null
  repo: string | null
  /** RL-16: GitHub repository id of the delivery (null when the payload has none); the deletion blanks payloads by it. */
  repo_id: number | null
  payload: unknown
}

export type ClaimResult = { status: "claimed"; token: string } | { status: "processed" } | { status: "in_progress" }

export type EventStore = {
  /**
   * Atomic claim of a delivery (one DB statement): `claimed` means the caller must process it (new row, or an
   * unfinished row whose claim is free or older than `leaseSeconds`) and carries the token of this claim;
   * `processed` - finished earlier; `in_progress` - another handler holds a fresh claim. Time comes from the database.
   */
  claimEvent(e: StoredEvent, leaseSeconds: number): Promise<ClaimResult>
  /** Frees the claim after a failed handler, only if the row is still claimed with this token. */
  releaseClaim(deliveryId: string, token: string): Promise<void>
  /** Marks the delivery processed, only if the row is still claimed with this token. False = the claim was taken over meanwhile. */
  markProcessed(deliveryId: string, token: string): Promise<boolean>
  /** RL-16: true if a run of a user WITHOUT the deletion mark uses this GitHub repository id. */
  hasLiveRunForRepo(repoId: number): Promise<boolean>
  /** Runs that use this GitHub repository id (one user; later one row per sprint). */
  findRunsByRepoId(repoId: number): Promise<{ id: string; user_id: string }[]>
  getGithubId(userId: string): Promise<number | null>
  /** The invite belongs to the repository: all runs of this user with this repo id become accepted. */
  markInviteAccepted(userId: string, repoId: number): Promise<void>
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : null)

/** jsonb cannot store U+0000; strip it from every string and key before the insert. */
export function stripNulls(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\u0000", "")
  if (Array.isArray(value)) return value.map(stripNulls)
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replaceAll("\u0000", ""), stripNulls(v)]))
  return value
}

function json(body: Json, status = 200) {
  return Response.json(body, { status })
}

/** `member` / `added`: the invitee accepted, so the invite of every run with this repository id is accepted. */
async function handleMemberAdded(store: EventStore, payload: Json, tickets: TicketDeps | null) {
  const repoId = isObject(payload.repository) && typeof payload.repository.id === "number" ? payload.repository.id : null
  const repoName = isObject(payload.repository) ? str(payload.repository.full_name) : null
  const memberId = isObject(payload.member) && typeof payload.member.id === "number" ? payload.member.id : null
  if (repoId === null || memberId === null) return
  const runs = await store.findRunsByRepoId(repoId)
  if (runs.length === 0) return
  const userId = runs[0].user_id
  // Match by the stable numeric GitHub id, not by the login (logins can change).
  if ((await store.getGithubId(userId)) !== memberId) return
  await store.markInviteAccepted(userId, repoId)
  // "You joined <repo>": once (dedupe key in the feed), attached to the first run of this repository.
  if (tickets && repoName) await recordJoined(tickets, runs[0], repoName)
}

async function processEvent(store: EventStore, tickets: TicketDeps | null, event: string, action: string | null, payload: Json) {
  if (event === "member" && action === "added") return handleMemberAdded(store, payload, tickets)
  // push, pull_request, workflow_run: the ticket loop. pull_request_review is recorded only (reviews come later).
  if (tickets) return handleTicketEvent(tickets, event, action, payload)
}

/** How long a claim blocks other handlers of the same delivery before it counts as abandoned. */
export const CLAIM_TIMEOUT_SECONDS = 5 * 60

export type WebhookDeps = {
  secret: string | undefined
  store: () => EventStore
  /** Ticket loop (state of tickets, GitHub reads); without it only member / invite events are handled. */
  tickets?: () => TicketDeps
  /**
   * Runs a task after the response was sent (Next.js `after`). Used only for `workflow_run`, whose handling downloads and
   * parses an artifact and can take longer than GitHub waits for an answer. Without it the event is handled before answering.
   */
  defer?: (task: () => Promise<void>) => void
  /** Called after the delivery was marked processed (not on failure): the route starts the review workers it collected (RL-09). Never fails the delivery. */
  afterProcessed?: () => void
}

/** Events answered at once and handled after the response (see `WebhookDeps.defer`). */
export const DEFERRED_EVENTS: readonly string[] = ["workflow_run"]

/**
 * Receiver: size cap while streaming -> signature over raw bytes -> atomic claim of the delivery id
 * (claim_github_event) -> process -> processed_at. Only event names and delivery ids are logged.
 */
export async function handleWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (!deps.secret) {
    console.error("[github-webhook] GITHUB_WEBHOOK_SECRET is not configured")
    return json({ error: "not configured" }, 500)
  }

  let raw: Buffer
  try {
    raw = await readBodyLimited(request)
  } catch (error) {
    if (error instanceof PayloadTooLargeError) return json({ error: "payload too large" }, 413)
    return json({ error: "bad request" }, 400)
  }

  if (!isValidSignature(deps.secret, raw, request.headers.get("x-hub-signature-256"))) {
    return json({ error: "invalid signature" }, 401)
  }

  const deliveryId = request.headers.get("x-github-delivery")
  const event = request.headers.get("x-github-event")
  if (!deliveryId || !event) return json({ error: "missing headers" }, 400)

  let payload: unknown
  try {
    payload = JSON.parse(raw.toString("utf8"))
  } catch {
    return json({ error: "invalid json" }, 400)
  }
  if (!isObject(payload)) return json({ error: "invalid json" }, 400)

  const action = str(payload.action)
  const repo = isObject(payload.repository) ? str(payload.repository.full_name) : null
  const repoId = isObject(payload.repository) && typeof payload.repository.id === "number" && Number.isSafeInteger(payload.repository.id) ? payload.repository.id : null

  try {
    const store = deps.store()
    // The signature was checked on the original bytes above; the stored copy has U+0000 removed.
    // TODO: rate limiting of this endpoint and of the server actions is not done; add before opening beyond the beta.
    // RL-16: the payload is kept only for an event of a handled kind whose repository belongs to the run of a user who is not being deleted.
    // Anything else is claimed (dedupe) with an empty payload and no repository name, and is not processed (nobody needs it).
    const needed = (HANDLED_EVENTS as readonly string[]).includes(event) && repoId !== null && (await store.hasLiveRunForRepo(repoId))
    const claim = await store.claimEvent(
      { delivery_id: deliveryId, event, action, repo: needed ? repo : null, repo_id: repoId, payload: needed ? stripNulls(payload) : {} },
      CLAIM_TIMEOUT_SECONDS,
    )
    // Not claimed: finished earlier, or another handler is working on it. Both answer 2xx so GitHub does not retry.
    if (claim.status !== "claimed") {
      console.info(`[github-webhook] duplicate ignored event=${event} delivery=${deliveryId} state=${claim.status}`)
      return claim.status === "processed" ? json({ ok: true, duplicate: true }) : json({ ok: true, duplicate: true, in_progress: true })
    }
    /** Handles the claimed delivery and marks it processed; on failure frees the claim (token) and rethrows. */
    const processClaimed = async () => {
      try {
        if (needed) await processEvent(store, deps.tickets?.() ?? null, event, action, payload)
        if (!(await store.markProcessed(deliveryId, claim.token))) {
          // The claim expired and another handler took the delivery over; the work is idempotent, so this is only a note.
          console.info(`[github-webhook] claim taken over before processed mark event=${event} delivery=${deliveryId}`)
        }
        try {
          deps.afterProcessed?.()
        } catch (error) {
          console.error(`[github-webhook] after-processed failed event=${event} delivery=${deliveryId} ${codeText(error)}`)
        }
      } catch (error) {
        // RL-16: after ANY error, if the repository no longer belongs to a live run (the user was deleted meanwhile; also the 403 of an archived
        // repository), the delivery is closed quietly: nothing to retry, nothing to log as an error.
        if (repoId !== null && !(await store.hasLiveRunForRepo(repoId).catch(() => true))) {
          console.info(`[github-webhook] user gone, skipped event=${event} delivery=${deliveryId}`)
          await store.markProcessed(deliveryId, claim.token).catch(() => false)
          return
        }
        await store.releaseClaim(deliveryId, claim.token).catch(() => {
          console.error(`[github-webhook] release failed event=${event} delivery=${deliveryId}`)
        })
        throw error
      }
    }
    if (deps.defer && DEFERRED_EVENTS.includes(event)) {
      // claim -> 200 -> handling in `after` -> markProcessed / releaseClaim with the token. An error is only logged (no payload):
      // the claim is free again for GitHub's redelivery, and the reconcile of the screens is the safety net.
      deps.defer(() =>
        processClaimed().catch((error) => {
          console.error(`[github-webhook] deferred failed event=${event} delivery=${deliveryId} ${codeText(error)}`)
        }),
      )
      console.info(`[github-webhook] event=${event} action=${action ?? "-"} delivery=${deliveryId} deferred`)
      return json({ ok: true, handled: true, deferred: true })
    }
    await processClaimed()
    const handled = (HANDLED_EVENTS as readonly string[]).includes(event)
    console.info(`[github-webhook] event=${event} action=${action ?? "-"} delivery=${deliveryId} handled=${handled}`)
    return json({ ok: true, handled })
  } catch (error) {
    // A 5xx shows the failed delivery in GitHub, where it can be redelivered.
    console.error(`[github-webhook] failed event=${event} delivery=${deliveryId} ${codeText(error)}`)
    return json({ error: "processing failed" }, 500)
  }
}
