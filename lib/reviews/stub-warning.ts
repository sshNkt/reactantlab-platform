let warned = false

/**
 * Without ANTHROPIC_API_KEY the AI client is the stub: reviews are approved by the tests alone, without Ana's comment. In production that
 * is a misconfiguration, so it is logged loudly, once per process (like lib/chat/enabled.ts). The key value is never read here.
 */
export function warnStubInProduction(env: Record<string, string | undefined> = process.env, log: { error(line: string): void } = console): void {
  if (env.NODE_ENV !== "production" || warned) return
  warned = true
  log.error("[review] ANTHROPIC_API_KEY is not set: reviews are approved by the tests only, without Ana's comment")
}

/** For tests. */
export function resetStubWarning(): void {
  warned = false
}
