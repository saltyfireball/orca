// BAD-1987 (FORK.md "Share a bot by GitHub username"): bots.teamShares.add's GitHub logins. Taken only
// with the provider Blackfish, where an account is a GitHub account; anywhere else they are refused,
// so Orca Cloud never hears of a share it cannot resolve.
import {
  BOT_SHARES_FULL,
  BOT_MAX_SHARES,
  type BotShare
} from '../../../shared/bots/sharing/bot-team-shares'
import { withBotShareGitHubInvites } from '../../../shared/fork/bot-share-github'
import { currentForkCloudProvider } from '../stably-cloud/stably-cloud-source'

export const GITHUB_SHARE_NEEDS_BLACKFISH =
  'Sharing with a GitHub username needs Blackfish Cloud. Share with an email instead.'

/** False when logins are given under another provider than Blackfish. */
export function forkGitHubSharesAllowed(githubLogins: readonly string[] | undefined): boolean {
  return (githubLogins?.length ?? 0) === 0 || currentForkCloudProvider() === 'blackfish'
}

/** The list with a GitHub share for each login not on it yet; throws BOT_SHARES_FULL past the cap. */
export function forkWithGitHubShares(
  shares: readonly BotShare[],
  githubLogins: readonly string[] | undefined,
  mint: () => { shareId: string; addedAt: number }
): BotShare[] {
  return withBotShareGitHubInvites(shares, githubLogins ?? [], mint, (count) => {
    if (count >= BOT_MAX_SHARES) {
      throw new Error(BOT_SHARES_FULL)
    }
  })
}
