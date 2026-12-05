import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import { requireEnv } from "./env.ts";
import { githubLog } from "./log.ts";
import { readPrivateKey } from "./private-key.ts";

/** Server-only. The private key comes from GITHUB_APP_PRIVATE_KEY (PEM), locally also from a file outside the project at GITHUB_APP_PRIVATE_KEY_PATH. */
export function createGitHubApp(): App {
  const privateKey = readPrivateKey();
  return new App({
    appId: requireEnv("GITHUB_APP_ID"),
    privateKey,
    // `request.log` is where @octokit/request writes deprecation warnings (it falls back to console otherwise). Defaults are merged
    // shallowly, so this is the only request option; add fetch/timeouts here together with it.
    Octokit: Octokit.defaults({ userAgent: "reactantlab-platform", request: { log: githubLog } }),
    // RL-41: no request paths (they hold repository names with logins) in logs; installation clients inherit it.
    log: githubLog,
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
