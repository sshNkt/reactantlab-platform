import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Events the platform handles (docs: https://docs.github.com/en/webhooks/webhook-events-and-payloads).
 * pull_request_review is kept: the app is subscribed to it and it will be needed for review state.
 */
export const HANDLED_EVENTS = ["pull_request", "pull_request_review", "workflow_run", "member", "push"] as const

/**
 * Body size cap, enforced while reading the stream. GitHub's own cap is 25 MB
 * (https://docs.github.com/en/webhooks/webhook-events-and-payloads#payload-cap), but the events we
 * subscribe to are tens of kilobytes (PR bodies are limited to 65 536 characters), and Vercel Functions
 * reject request bodies above 4.5 MB anyway (https://vercel.com/docs/functions/limitations#request-body-size).
 * 4 MiB leaves a wide margin for real events and bounds memory and the size of a stored jsonb row.
 */
export const MAX_BODY_BYTES = 4 * 1024 * 1024

export class PayloadTooLargeError extends Error {
  constructor() {
    super("payload too large")
  }
}

/** Reads the raw body, aborting as soon as the cap is exceeded (Content-Length alone is not trusted). */
export async function readBodyLimited(request: Request, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length") ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError()
  if (!request.body) return Buffer.alloc(0)

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new PayloadTooLargeError()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}

/**
 * Signature check over the raw bytes, constant-time compare:
 * https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
 */
export function isValidSignature(secret: string, rawBody: Uint8Array, signature: string | null): boolean {
  const match = signature ? /^sha256=([0-9a-f]{64})$/i.exec(signature) : null
  if (!match) return false
  const expected = createHmac("sha256", secret).update(rawBody).digest()
  const actual = Buffer.from(match[1], "hex")
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
