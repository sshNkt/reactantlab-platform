import type { TicketDeps } from "./deps"
import type { PullAuthor } from "./github"
import { logErrorDetailed } from "./errors"

/**
 * Is this GitHub user the bot user of OUR App (`<slug>[bot]`, the one that opens Kai's PR and pushes his branch)?
 * Another bot (Dependabot, ...) is not: its PRs and pushes are ordinary ones. The id is compared when GitHub gave it, else the login.
 * The bot is read once per process (`deps.kai.bot`, cached in ./kai-bot.ts). When it cannot be read the answer is "no" (the PR or push is
 * handled as the student's) and the failure is logged (code and status only); it is read again on the next call.
 */
export async function isOurApp(deps: Pick<TicketDeps, "kai">, who: PullAuthor | null | undefined): Promise<boolean> {
  if (!deps.kai || !who || (who.id === null && who.login === null)) return false
  try {
    const bot = await deps.kai.bot()
    return who.id !== null ? who.id === bot.id : who.login === `${bot.slug}[bot]`
  } catch (error) {
    logErrorDetailed("kai bot unknown", error)
    return false
  }
}
