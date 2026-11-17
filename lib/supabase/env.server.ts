import "server-only"

// Server-only env: secrets and non-public settings. Never import from client code.
function missing(name: string): never {
  throw new Error(`Missing environment variable: ${name}`)
}

export function getSecretKey() {
  const secretKey = process.env.SUPABASE_SECRET_KEY
  if (!secretKey) missing("SUPABASE_SECRET_KEY")
  return secretKey
}

// Normalizes SITE_URL to a bare origin: http(s) only, no path, query or trailing slash.
export function parseSiteUrl(raw: string | undefined): string {
  if (!raw) missing("SITE_URL")
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("SITE_URL is not a valid URL")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("SITE_URL must use http or https")
  }
  if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") {
    throw new Error("SITE_URL must be an origin without path, query or credentials")
  }
  return url.origin
}

export function getSiteUrl() {
  return parseSiteUrl(process.env.SITE_URL)
}
