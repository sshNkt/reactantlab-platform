import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import { requireEnv } from "./env.ts";

/** Server-only. The private key is read from the file at GITHUB_APP_PRIVATE_KEY_PATH. */
export function createGitHubApp(): App {
  const privateKey = readFileSync(resolve(requireEnv("GITHUB_APP_PRIVATE_KEY_PATH")), "utf8");
  return new App({
    appId: requireEnv("GITHUB_APP_ID"),
    privateKey,
    Octokit: Octokit.defaults({ userAgent: "reactantlab-platform" }),
  });
}

export function getOrg(): string {
  return requireEnv("GITHUB_ORG");
}

/** Octokit authenticated as the app installation; tokens are minted and refreshed by octokit. */
export type InstallationClient = Octokit;

export async function getInstallationClient(app = createGitHubApp()): Promise<InstallationClient> {
  // App was built with the @octokit/rest Octokit class, so the instance has REST + paginate plugins.
  return (await app.getInstallationOctokit(Number(requireEnv("GITHUB_APP_INSTALLATION_ID")))) as unknown as Octokit;
}
