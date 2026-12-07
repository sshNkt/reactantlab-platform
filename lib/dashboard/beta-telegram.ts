import "server-only"

/**
 * RL-18: the address of the beta Telegram group, shown on the `waiting` screen (Home, "Next step", state 1).
 * Only an https://t.me/... address is accepted: scheme `https:` exactly, host `t.me` exactly (not `t.me.example.com`, not a user-info
 * trick like `https://t.me@example.com`), no user-info, no port, a non-empty path. Anything else counts as "not set".
 * Parsing with `new URL`: https://developer.mozilla.org/en-US/docs/Web/API/URL
 */
export function parseBetaTelegramUrl(value: string | undefined | null): string | null {
  const raw = value?.trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.hostname !== "t.me") return null
  if (url.username !== "" || url.password !== "" || url.port !== "") return null
  if (url.pathname === "/" || url.pathname === "") return null
  return url.href
}

/**
 * Reads BETA_TELEGRAM_URL (server only, no NEXT_PUBLIC_ prefix, so the value is never sent to the browser as configuration).
 * The value is never logged: an invalid one is simply treated as not set.
 */
export function betaTelegramUrl(): string | null {
  return parseBetaTelegramUrl(process.env.BETA_TELEGRAM_URL)
}
