// BAD-1987 (FORK.md "Share a bot by GitHub username"): a bot's GitHub share goes in its hello only to
// the Blackfish Cloud connector, which resolves it by login; Orca Cloud knows no such share, so with
// any other provider it is left out and the hello stays as upstream sends it.
import type { BotGitHubShare } from '../../../shared/fork/bot-share-github'
import { currentForkCloudProvider } from '../stably-cloud/stably-cloud-source'

export function forkHelloGitHubShare(
  share: BotGitHubShare
): { shareId: string; githubLogin: string }[] {
  return currentForkCloudProvider() === 'blackfish'
    ? [{ shareId: share.shareId, githubLogin: share.githubLogin }]
    : []
}
