import "server-only"
import { NotifyError, type Notifier } from "./types"

/** The request is cut after this long; the webhook handler and the cron have their own time limits. */
export const TELEGRAM_TIMEOUT_MS = 5_000

const readEnv = (name: string): string | null => {
  const value = process.env[name]?.trim()
  return value ? value : null
}

/**
 * Telegram Bot API sendMessage: https://core.telegram.org/bots/api#sendmessage (fields `chat_id`, `text` 1-4096 characters,
 * `link_preview_options`). Without `parse_mode` the text is plain. The answer is JSON with a Boolean `ok`
 * (https://core.telegram.org/bots/api#making-requests); only `ok` is read.
 * Variables: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (server only, Vercel Production). The token stands in the URL, so the URL and the original
 * error are never logged and never put into an error message: a failure becomes a NotifyError with a fixed reason.
 */
export function createTelegramNotifier(fetchFn: typeof fetch = fetch): Notifier {
  return {
    configured: () => readEnv("TELEGRAM_BOT_TOKEN") !== null && readEnv("TELEGRAM_CHAT_ID") !== null,
    async send(text) {
      const token = readEnv("TELEGRAM_BOT_TOKEN")
      const chatId = readEnv("TELEGRAM_CHAT_ID")
      if (token === null || chatId === null) throw new NotifyError("not_configured")
      let res: Response
      try {
        res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
          signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
          cache: "no-store",
        })
      } catch {
        // Neither the name nor the message of the error: a network error of fetch may carry the URL.
        throw new NotifyError("network")
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw new NotifyError(`http_${res.status}`)
      }
      let body: unknown
      try {
        body = await res.json()
      } catch {
        throw new NotifyError("bad_answer")
      }
      if (typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) throw new NotifyError("api_refused")
    },
  }
}
