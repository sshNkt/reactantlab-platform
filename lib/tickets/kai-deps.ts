import "server-only"
import type { InstallationClient } from "@/lib/github/server"
import type { KaiDeps } from "./deps"
import { loadKaiFiles } from "./kai-files"
import { createKaiGithub } from "./kai-github"
import { resolveAppBot } from "./kai-bot"

/** Real wiring of Kai's PR (RL-14): the installation client, the App bot user and the files of the change on disk. Nothing is called until a PR is due. */
export function createKaiDeps(getClient: () => Promise<InstallationClient>): KaiDeps {
  const bot = () => resolveAppBot(getClient)
  return { github: createKaiGithub(getClient, bot), loadFiles: loadKaiFiles, bot }
}
