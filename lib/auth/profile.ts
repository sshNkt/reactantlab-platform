import type { User } from "@supabase/supabase-js"

export type GithubProfile = {
  id: string
  github_id: number
  github_login: string
  email: string | null
  avatar_url: string | null
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null
}

function parseGithubId(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function parseHttpsUrl(value: unknown): string | null {
  const s = str(value)
  if (!s) return null
  try {
    return new URL(s).protocol === "https:" ? s : null
  } catch {
    return null
  }
}

// Reads the GitHub identity of a Supabase user: identity_data holds provider_id, user_name,
// avatar_url, email. user_metadata is not used: it is not tied to the GitHub identity.
export function parseGithubProfile(user: User): GithubProfile | null {
  const identity = user.identities?.find((i) => i.provider === "github")
  if (!identity) return null
  const data: Record<string, unknown> = { ...identity.identity_data }

  const github_id = parseGithubId(data.provider_id ?? data.sub ?? identity.id)
  const github_login = str(data.user_name) ?? str(data.preferred_username)
  if (!github_id || !github_login) return null

  const rawEmail = str(user.email) ?? str(data.email)
  return {
    id: user.id,
    github_id,
    github_login,
    email: rawEmail && rawEmail.includes("@") ? rawEmail : null,
    avatar_url: parseHttpsUrl(data.avatar_url),
  }
}
