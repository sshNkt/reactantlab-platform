import "server-only"

// App code (actions, pages, lib/projects) imports GitHub helpers from here, so a client import fails the build.
// Scripts import the underlying modules directly.
export { createGitHubApp, getInstallationClient, getOrg } from "./client.ts"
export type { InstallationClient } from "./client.ts"
export {
  generateFromTemplate,
  getInviteState,
  getRepo,
  inviteCollaborator,
  protectMain,
  safeError,
  waitForBranch,
} from "./repos.ts"
export type { InviteState, Invitee } from "./repos.ts"
