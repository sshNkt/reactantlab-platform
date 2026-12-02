import "server-only"

// App code (actions, pages, lib/projects) imports GitHub helpers from here, so a client import fails the build.
// Scripts import the underlying modules directly.
import { createGitHubApp as createBaseGitHubApp, getInstallationClient as getBaseInstallationClient, getOrg, type InstallationClient } from "./client.ts"
import { pauseHook } from "./rate-pause"
import { serverRatePause } from "./rate-pause-store"

export { getOrg }
export type { InstallationClient }

/** The App (its own JWT client too, e.g. the bot lookup of Kai) goes through the same pause as the installation client. */
export function createGitHubApp(): ReturnType<typeof createBaseGitHubApp> {
  const app = createBaseGitHubApp()
  app.octokit.hook.wrap("request", pauseHook(serverRatePause()) as unknown as Parameters<typeof app.octokit.hook.wrap<"request">>[1])
  return app
}

/**
 * The installation client of the app code. RL-25: every request of it goes through the pause of the GitHub rate limit (the one place
 * that stops GitHub requests, see ./rate-pause.ts); scripts use ./client.ts directly and are not paused.
 */
export async function getInstallationClient(app = createGitHubApp()): Promise<InstallationClient> {
  const client = await getBaseInstallationClient(app)
  const hook = pauseHook(serverRatePause())
  // https://github.com/octokit/core.js#hooks : `hook.wrap("request", fn)` wraps every request of this instance (rest.*, paginate included).
  client.hook.wrap("request", hook as unknown as Parameters<typeof client.hook.wrap<"request">>[1])
  return client
}
export {
  generateFromTemplate,
  getInviteState,
  getRepo,
  inviteCollaborator,
  protectMain,
  waitForBranch,
} from "./repos.ts"
export type { InviteState, Invitee } from "./repos.ts"
