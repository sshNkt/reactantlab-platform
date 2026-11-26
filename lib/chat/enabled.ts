import "server-only"

let warned = false

/** The chat with Kai exists only with a real AI key. The key itself is never read out, only whether it is there. */
export function chatEnabled(env: Record<string, string | undefined> = process.env, log: { error(line: string): void } = console): boolean {
  const on = Boolean(env.ANTHROPIC_API_KEY?.trim())
  if (!on && env.NODE_ENV === "production" && !warned) {
    warned = true
    log.error("[chat] ANTHROPIC_API_KEY is not set: the chat with Kai is hidden")
  }
  return on
}

/** For tests. */
export function resetChatKeyWarning(): void {
  warned = false
}
