import { codeText } from "@/lib/tickets/errors"
import { NotifyError } from "./types"

/** One log line per failure: a fixed place name and a code. Never the text of an error (a Telegram URL holds the bot token), a login, a repository name or a payload. */
export function logFailure(where: string, error: unknown): void {
  const detail = error instanceof NotifyError ? `reason=${error.reason}` : codeText(error)
  console.error(`[incidents] ${where} ${detail}`)
}
