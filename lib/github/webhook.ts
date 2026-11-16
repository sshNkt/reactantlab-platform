import { verify } from "@octokit/webhooks-methods";

/**
 * Events the platform handles (docs: https://docs.github.com/en/webhooks/webhook-events-and-payloads).
 * pull_request_review is kept: the app is subscribed to it and it will be needed for review state.
 */
export const HANDLED_EVENTS = ["pull_request", "pull_request_review", "workflow_run", "member"] as const;

const DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED = 5000;

/**
 * In-memory replay guard keyed by X-GitHub-Delivery. NOT suitable for production:
 * it is per-instance and lost on restart/cold start. Production needs a table or
 * key-value store with a unique constraint on the delivery id.
 */
const seen = new Map<string, number>();

/** Returns true if this delivery id was already processed; otherwise records it. */
export function isDuplicateDelivery(id: string, now = Date.now()): boolean {
  for (const [key, at] of seen) {
    if (now - at > DELIVERY_TTL_MS) seen.delete(key);
    else break; // Map keeps insertion order, so the rest are newer
  }
  if (seen.has(id)) return true;
  if (seen.size >= MAX_TRACKED) seen.delete(seen.keys().next().value as string);
  seen.set(id, now);
  return false;
}

/** Signature check over the raw body: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries */
export async function isValidSignature(secret: string, rawBody: string, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  try {
    return await verify(secret, rawBody, signature);
  } catch {
    return false;
  }
}
