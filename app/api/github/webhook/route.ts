import { NextResponse } from "next/server";
// Node.js runtime is the default (route segment config "runtime" is not allowed with cacheComponents).
import { HANDLED_EVENTS, isDuplicateDelivery, isValidSignature } from "@/lib/github/webhook";

const MAX_BODY_BYTES = 25 * 1024 * 1024;

// Delivery ids and event names are safe to log; bodies are not logged.
export async function POST(request: Request): Promise<NextResponse> {
  const secret = process.env.GITHUB_WEBHOOK_SECRET?.trim();
  if (!secret) {
    console.error("[github-webhook] GITHUB_WEBHOOK_SECRET is not configured");
    return NextResponse.json({ error: "not configured" }, { status: 500 });
  }

  // GitHub caps webhook payloads at 25 MB: https://docs.github.com/en/webhooks/webhook-events-and-payloads#payload-cap
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return NextResponse.json({ error: "payload too large" }, { status: 413 });

  const rawBody = await request.text();
  const valid = await isValidSignature(secret, rawBody, request.headers.get("x-hub-signature-256"));
  if (!valid) return NextResponse.json({ error: "invalid signature" }, { status: 401 });

  const deliveryId = request.headers.get("x-github-delivery");
  const event = request.headers.get("x-github-event");
  if (!deliveryId || !event) return NextResponse.json({ error: "missing headers" }, { status: 400 });

  if (isDuplicateDelivery(deliveryId)) {
    console.info(`[github-webhook] duplicate ignored event=${event} delivery=${deliveryId}`);
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const handled = (HANDLED_EVENTS as readonly string[]).includes(event);
  console.info(`[github-webhook] event=${event} delivery=${deliveryId} handled=${handled}`);
  return NextResponse.json({ ok: true, handled });
}
