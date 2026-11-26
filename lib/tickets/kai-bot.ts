import "server-only"
import { createGitHubApp, type InstallationClient } from "@/lib/github/server"
import type { AppBot } from "./kai-github"

/** What the lookup needs: the App-level client (JWT) for `GET /app`, the installation client for `GET /users/{username}`. */
export type BotLookup = {
  getApp: () => Promise<{ request: (route: "GET /app") => Promise<{ data: { slug?: string | null } | null }> }>
  getInstallation: () => Promise<Pick<InstallationClient, "request">>
}

/**
 * The bot user of the platform's GitHub App, read once per process (a failed read is not kept):
 *  - the slug: get the authenticated app, needs the App JWT, no installation: https://docs.github.com/en/rest/apps/apps#get-the-authenticated-app
 *  - the id of `<slug>[bot]`: get a user, a public endpoint, sent with the INSTALLATION token. The App JWT client refuses routes that are not
 *    App-level (auth-app throws before the request is sent): https://docs.github.com/en/rest/users/users#get-a-user
 * The id is not the App id (`GITHUB_APP_ID`), so it cannot be derived from the environment.
 */
export function createAppBotResolver(lookup: BotLookup): () => Promise<AppBot> {
  let cached: Promise<AppBot> | null = null
  return () => {
    cached ??= (async () => {
      const { data: info } = await (await lookup.getApp()).request("GET /app")
      const slug = info?.slug
      if (typeof slug !== "string" || slug === "") throw new Error("app slug missing")
      const { data: user } = await (await lookup.getInstallation()).request("GET /users/{username}", { username: `${slug}[bot]` })
      if (typeof user.id !== "number") throw new Error("bot user id missing")
      return { id: user.id, slug }
    })().catch((e: unknown) => {
      cached = null
      throw e
    })
    return cached
  }
}

let resolver: (() => Promise<AppBot>) | null = null

/**
 * Process-wide resolver with the real clients. The installation client of the FIRST caller is remembered for the process (the result is
 * cached too); that is safe because the platform has a single installation (`GITHUB_APP_INSTALLATION_ID`), so every caller's client is the same one.
 */
export function resolveAppBot(getInstallation: () => Promise<InstallationClient>): Promise<AppBot> {
  resolver ??= createAppBotResolver({
    getApp: async () => createGitHubApp().octokit as unknown as Awaited<ReturnType<BotLookup["getApp"]>>,
    getInstallation: () => getInstallation(),
  })
  return resolver()
}
