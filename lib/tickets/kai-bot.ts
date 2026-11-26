import "server-only"
import { createGitHubApp } from "@/lib/github/server"
import type { AppBot } from "./kai-github"

let cached: Promise<AppBot> | null = null

/**
 * The bot user of the platform's GitHub App, read once per server process:
 *  - the slug: get the authenticated app (App JWT, no installation) https://docs.github.com/en/rest/apps/apps#get-the-authenticated-app
 *  - the id of `<slug>[bot]`: get a user (public) https://docs.github.com/en/rest/users/users#get-a-user
 * The id is not the App id (`GITHUB_APP_ID`), so it cannot be derived from the environment. A failed read is not kept.
 */
export function resolveAppBot(): Promise<AppBot> {
  cached ??= (async () => {
    const app = createGitHubApp()
    const { data: info } = await app.octokit.request("GET /app")
    const slug = info?.slug
    if (typeof slug !== "string" || slug === "") throw new Error("app slug missing")
    const { data: user } = await app.octokit.request("GET /users/{username}", { username: `${slug}[bot]` })
    if (typeof user.id !== "number") throw new Error("bot user id missing")
    return { id: user.id, slug }
  })().catch((e: unknown) => {
    cached = null
    throw e
  })
  return cached
}
